import Compression
import Foundation

/// Pure-Swift streaming ZIP / ZIP64 reader built on FileHandle and Apple Compression (DEFLATE),
/// enforcing strict traversal, entry count, per-entry actual inflated size, and cumulative archive size limits.
enum ZipArchiveError: Error, Equatable {
    case invalidArchive
    case unsupportedCompression
    case traversalPath
    case tooManyEntries
    case entryTooLarge
    case archiveTooLarge
    case crcMismatch
    case corruptStream
}

struct ZipEntry: Equatable, Sendable {
    let path: String
    let method: UInt16
    let crc32: UInt32
    let compressedSize: UInt64
    let uncompressedSize: UInt64
    let localHeaderOffset: UInt64
}

struct ZipLimits: Sendable {
    let maxEntries: Int
    let maxEntryBytes: Int
    let maxTotalBytes: Int

    static let `default` = ZipLimits(
        maxEntries: 50_000,
        maxEntryBytes: 64 * 1024 * 1024,
        maxTotalBytes: 512 * 1024 * 1024
    )
}

final class ZipBudget: @unchecked Sendable {
    let maxTotalBytes: Int
    private var used: Int = 0
    private let lock = NSLock()

    init(maxTotalBytes: Int) {
        self.maxTotalBytes = maxTotalBytes
    }

    func consume(_ delta: Int) -> Bool {
        lock.withLock {
            if delta < 0 || used > maxTotalBytes - delta { return false }
            used += delta
            return true
        }
    }
}

private protocol ZipByteSource {
    var totalLength: UInt64 { get }
    func readBytes(offset: UInt64, length: Int) throws -> Data
}

private final class DataByteSource: ZipByteSource {
    private let data: Data
    var totalLength: UInt64 { UInt64(data.count) }
    init(_ data: Data) { self.data = data }

    func readBytes(offset: UInt64, length: Int) throws -> Data {
        guard length >= 0, offset <= totalLength else { throw ZipArchiveError.invalidArchive }
        let remaining = totalLength - offset
        guard UInt64(length) <= remaining else { throw ZipArchiveError.invalidArchive }
        let start = Int(offset)
        return data.subdata(in: start..<(start + length))
    }
}

private final class FileByteSource: ZipByteSource {
    private let handle: FileHandle
    let totalLength: UInt64

    init(url: URL) throws {
        let fh = try FileHandle(forReadingFrom: url)
        self.handle = fh
        self.totalLength = try fh.seekToEnd()
    }

    deinit { try? handle.close() }

    func readBytes(offset: UInt64, length: Int) throws -> Data {
        guard length >= 0, offset <= totalLength else { throw ZipArchiveError.invalidArchive }
        let remaining = totalLength - offset
        guard UInt64(length) <= remaining else { throw ZipArchiveError.invalidArchive }
        try handle.seek(toOffset: offset)
        guard let d = try handle.read(upToCount: length), d.count == length else {
            throw ZipArchiveError.invalidArchive
        }
        return d
    }
}

final class ZipArchive {
    private let source: ZipByteSource
    let limits: ZipLimits
    let budget: ZipBudget
    let entries: [ZipEntry]

    init(url: URL, limits: ZipLimits = .default, budget: ZipBudget? = nil) throws {
        self.source = try FileByteSource(url: url)
        self.limits = limits
        self.budget = budget ?? ZipBudget(maxTotalBytes: limits.maxTotalBytes)
        self.entries = try Self.parseCentralDirectory(source: self.source, limits: limits)
    }

    init(data: Data, limits: ZipLimits = .default, budget: ZipBudget? = nil) throws {
        self.source = DataByteSource(data)
        self.limits = limits
        self.budget = budget ?? ZipBudget(maxTotalBytes: limits.maxTotalBytes)
        self.entries = try Self.parseCentralDirectory(source: self.source, limits: limits)
    }

    /// Streams and decompresses one entry, tracking actual inflated bytes against per-entry and cumulative caps.
    func readEntry(_ entry: ZipEntry, maxEntryBytesOverride: Int? = nil) throws -> Data {
        let entryCap = min(limits.maxEntryBytes, maxEntryBytesOverride ?? limits.maxEntryBytes)
        if entry.uncompressedSize > UInt64(entryCap) { throw ZipArchiveError.entryTooLarge }
        if entry.compressedSize > source.totalLength { throw ZipArchiveError.invalidArchive }

        guard entry.localHeaderOffset <= source.totalLength,
              source.totalLength - entry.localHeaderOffset >= 30 else {
            throw ZipArchiveError.invalidArchive
        }
        let localHdr = try source.readBytes(offset: entry.localHeaderOffset, length: 30)
        guard le32(localHdr, 0) == 0x0403_4B50 else { throw ZipArchiveError.invalidArchive }
        let nameLen = UInt64(le16(localHdr, 26))
        let extraLen = UInt64(le16(localHdr, 28))
        let afterHeader = entry.localHeaderOffset + 30
        guard source.totalLength - afterHeader >= nameLen,
              source.totalLength - (afterHeader + nameLen) >= extraLen else {
            throw ZipArchiveError.invalidArchive
        }
        let dataOffset = afterHeader + nameLen + extraLen
        guard entry.compressedSize <= source.totalLength - dataOffset,
              entry.compressedSize <= UInt64(limits.maxTotalBytes) else {
            throw ZipArchiveError.archiveTooLarge
        }
        let compressed = try source.readBytes(offset: dataOffset, length: Int(entry.compressedSize))

        let output: Data
        switch entry.method {
        case 0:
            guard compressed.count <= entryCap else { throw ZipArchiveError.entryTooLarge }
            guard budget.consume(compressed.count) else { throw ZipArchiveError.archiveTooLarge }
            output = compressed
        case 8:
            output = try inflateRawDeflate(compressed, entryCap: entryCap)
        default:
            throw ZipArchiveError.unsupportedCompression
        }

        if UInt64(output.count) != entry.uncompressedSize {
            throw ZipArchiveError.corruptStream
        }
        if CRC32.checksum(output) != entry.crc32 {
            throw ZipArchiveError.crcMismatch
        }
        return output
    }

    private func inflateRawDeflate(_ compressed: Data, entryCap: Int) throws -> Data {
        let chunkSize = 64 * 1024
        let dst = UnsafeMutablePointer<UInt8>.allocate(capacity: chunkSize)
        defer { dst.deallocate() }
        var stream = compression_stream(dst_ptr: dst, dst_size: chunkSize, src_ptr: dst, src_size: 0, state: nil)
        guard compression_stream_init(&stream, COMPRESSION_STREAM_DECODE, COMPRESSION_ZLIB) == COMPRESSION_STATUS_OK else {
            throw ZipArchiveError.corruptStream
        }
        defer { compression_stream_destroy(&stream) }

        var output = Data()
        var failure: ZipArchiveError?
        var ran = false

        compressed.withUnsafeBytes { (raw: UnsafeRawBufferPointer) in
            guard let base = raw.bindMemory(to: UInt8.self).baseAddress else { return }
            stream.src_ptr = base
            stream.src_size = compressed.count
            ran = true
            while true {
                stream.dst_ptr = dst
                stream.dst_size = chunkSize
                let status = compression_stream_process(&stream, Int32(COMPRESSION_STREAM_FINALIZE.rawValue))
                let produced = chunkSize - stream.dst_size
                if produced > 0 {
                    if output.count + produced > entryCap {
                        failure = .entryTooLarge
                        break
                    }
                    if !budget.consume(produced) {
                        failure = .archiveTooLarge
                        break
                    }
                    output.append(dst, count: produced)
                }
                if status == COMPRESSION_STATUS_END { break }
                if status != COMPRESSION_STATUS_OK {
                    failure = .corruptStream
                    break
                }
            }
        }
        if !ran && compressed.isEmpty {
            return Data()
        }
        if let failure { throw failure }
        return output
    }

    private static func parseCentralDirectory(source: ZipByteSource, limits: ZipLimits) throws -> [ZipEntry] {
        let fileLen = source.totalLength
        guard fileLen >= 22 else { throw ZipArchiveError.invalidArchive }

        let tailSize = Int(min(fileLen, 65_557))
        let tailOffset = fileLen - UInt64(tailSize)
        let tail = try source.readBytes(offset: tailOffset, length: tailSize)

        var eocdLocalIdx: Int?
        var i = tailSize - 22
        while i >= 0 {
            if le32(tail, i) == 0x0605_4B50 {
                let commentLen = Int(le16(tail, i + 20))
                if i + 22 + commentLen == tailSize {
                    eocdLocalIdx = i
                    break
                }
            }
            i -= 1
        }
        guard let eocdIdx = eocdLocalIdx else { throw ZipArchiveError.invalidArchive }

        var entryCount = UInt64(le16(tail, eocdIdx + 10))
        var cdSize = UInt64(le32(tail, eocdIdx + 12))
        var cdOffset = UInt64(le32(tail, eocdIdx + 16))
        let eocdAbsOffset = tailOffset + UInt64(eocdIdx)

        if entryCount == 0xFFFF || cdSize == 0xFFFF_FFFF || cdOffset == 0xFFFF_FFFF {
            guard eocdAbsOffset >= 20 else { throw ZipArchiveError.invalidArchive }
            let loc = try source.readBytes(offset: eocdAbsOffset - 20, length: 20)
            guard le32(loc, 0) == 0x0706_4B50 else { throw ZipArchiveError.invalidArchive }
            let z64Offset = le64(loc, 8)
            guard fileLen >= 56, z64Offset <= fileLen - 56 else { throw ZipArchiveError.invalidArchive }
            let z64 = try source.readBytes(offset: z64Offset, length: 56)
            guard le32(z64, 0) == 0x0606_4B50 else { throw ZipArchiveError.invalidArchive }
            entryCount = le64(z64, 32)
            cdSize = le64(z64, 40)
            cdOffset = le64(z64, 48)
        }

        if entryCount > UInt64(limits.maxEntries) { throw ZipArchiveError.tooManyEntries }
        guard cdOffset <= fileLen, cdSize <= fileLen - cdOffset, cdSize <= 64 * 1024 * 1024 else {
            throw ZipArchiveError.invalidArchive
        }

        let cdData = try source.readBytes(offset: cdOffset, length: Int(cdSize))
        var entries: [ZipEntry] = []
        entries.reserveCapacity(Int(min(entryCount, 4096)))
        var cursor = 0

        for _ in 0..<Int(entryCount) {
            guard cursor + 46 <= cdData.count, le32(cdData, cursor) == 0x0201_4B50 else {
                throw ZipArchiveError.invalidArchive
            }
            let method = le16(cdData, cursor + 10)
            let crc32 = le32(cdData, cursor + 16)
            var compSize = UInt64(le32(cdData, cursor + 20))
            var uncompSize = UInt64(le32(cdData, cursor + 24))
            let nameLen = Int(le16(cdData, cursor + 28))
            let extraLen = Int(le16(cdData, cursor + 30))
            let commentLen = Int(le16(cdData, cursor + 32))
            var localOffset = UInt64(le32(cdData, cursor + 42))
            let flags = le16(cdData, cursor + 8)

            let recordEnd = cursor + 46 + nameLen + extraLen + commentLen
            guard recordEnd <= cdData.count else { throw ZipArchiveError.invalidArchive }

            let nameData = cdData.subdata(in: (cursor + 46)..<(cursor + 46 + nameLen))
            let isUTF8 = (flags & 0x0800) != 0
            let rawName = String(data: nameData, encoding: isUTF8 ? .utf8 : .isoLatin1)
                ?? String(decoding: nameData, as: UTF8.self)
            try validateSafePath(rawName)

            let extraData = cdData.subdata(in: (cursor + 46 + nameLen)..<(cursor + 46 + nameLen + extraLen))
            if compSize == 0xFFFF_FFFF || uncompSize == 0xFFFF_FFFF || localOffset == 0xFFFF_FFFF {
                parseZip64Extra(extraData, uncompSize: &uncompSize, compSize: &compSize, localOffset: &localOffset)
            }

            if !rawName.hasSuffix("/") {
                entries.append(ZipEntry(
                    path: rawName,
                    method: method,
                    crc32: crc32,
                    compressedSize: compSize,
                    uncompressedSize: uncompSize,
                    localHeaderOffset: localOffset
                ))
            }
            cursor = recordEnd
        }

        return entries
    }

    private static func validateSafePath(_ path: String) throws {
        if path.isEmpty || path.hasPrefix("/") || path.contains("\\") || path.contains("\0") {
            throw ZipArchiveError.traversalPath
        }
        for component in path.split(separator: "/", omittingEmptySubsequences: false) {
            if component == ".." { throw ZipArchiveError.traversalPath }
        }
    }

    private static func parseZip64Extra(
        _ extra: Data,
        uncompSize: inout UInt64,
        compSize: inout UInt64,
        localOffset: inout UInt64
    ) {
        var pos = 0
        while pos + 4 <= extra.count {
            let tag = le16(extra, pos)
            let sz = Int(le16(extra, pos + 2))
            let bodyStart = pos + 4
            guard bodyStart + sz <= extra.count else { break }
            if tag == 0x0001 {
                var off = bodyStart
                if uncompSize == 0xFFFF_FFFF, off + 8 <= bodyStart + sz {
                    uncompSize = le64(extra, off); off += 8
                }
                if compSize == 0xFFFF_FFFF, off + 8 <= bodyStart + sz {
                    compSize = le64(extra, off); off += 8
                }
                if localOffset == 0xFFFF_FFFF, off + 8 <= bodyStart + sz {
                    localOffset = le64(extra, off)
                }
                return
            }
            pos = bodyStart + sz
        }
    }
}

private func le16(_ d: Data, _ o: Int) -> UInt16 {
    UInt16(d[d.startIndex + o]) | (UInt16(d[d.startIndex + o + 1]) << 8)
}

private func le32(_ d: Data, _ o: Int) -> UInt32 {
    UInt32(d[d.startIndex + o])
        | (UInt32(d[d.startIndex + o + 1]) << 8)
        | (UInt32(d[d.startIndex + o + 2]) << 16)
        | (UInt32(d[d.startIndex + o + 3]) << 24)
}

private func le64(_ d: Data, _ o: Int) -> UInt64 {
    UInt64(le32(d, o)) | (UInt64(le32(d, o + 4)) << 32)
}
