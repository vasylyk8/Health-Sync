import Foundation

enum GarminImporterError: LocalizedError {
    case unreadableFile
    case notAGarminExport
    case emptyExport
    case corruptArchive

    var errorDescription: String? {
        switch self {
        case .unreadableFile: return Copy.Garmin.unreadableFile
        case .notAGarminExport: return Copy.Garmin.notAGarminExport
        case .emptyExport: return Copy.Garmin.emptyExport
        case .corruptArchive: return Copy.Garmin.corruptArchive
        }
    }
}

/// Coordinates on-device parsing of a Garmin GDPR account export ZIP and chunked upload to KROK.
enum GarminExportImporter {
    static let maxWorkoutsPerBatch = 150
    static let maxDaysPerBatch = 365
    static let maxBatchJsonBytes = 256 * 1024

    static func runImport(
        fileURL: URL,
        backend: Backend,
        onProgress: @MainActor @Sendable (Double) -> Void
    ) async throws -> GarminStatus {
        await onProgress(0.05)

        // 1. Parse and validate entirely on-device before bumping connVersion on the server.
        let parsed: GarminParseResult = try await Task.detached(priority: .userInitiated) {
            let scoped = fileURL.startAccessingSecurityScopedResource()
            defer { if scoped { fileURL.stopAccessingSecurityScopedResource() } }
            do {
                return try GarminExportParser.parse(zipURL: fileURL)
            } catch let err as GarminExportError {
                switch err {
                case .notAGarminExport: throw GarminImporterError.notAGarminExport
                case .emptyImport: throw GarminImporterError.emptyExport
                case .corruptArchive: throw GarminImporterError.corruptArchive
                }
            } catch let err as ZipArchiveError {
                _ = err
                throw GarminImporterError.corruptArchive
            } catch {
                throw GarminImporterError.unreadableFile
            }
        }.value

        await onProgress(0.35)

        let workoutChunks = chunk(parsed.workouts, maxCount: maxWorkoutsPerBatch, maxBytes: maxBatchJsonBytes)
        let dayChunks = chunk(parsed.days, maxCount: maxDaysPerBatch, maxBytes: maxBatchJsonBytes)
        let totalSteps = max(1, workoutChunks.count + dayChunks.count)
        let windowStart = parsed.windowStart ?? (Date().timeIntervalSince1970 * 1000.0 - 86_400_000)
        let windowEnd = parsed.windowEnd ?? (Date().timeIntervalSince1970 * 1000.0)

        // 2. Start import session only after on-device parse confirmed > 0 records.
        let start = try await backend.startGarminImport()
        var completed = 0

        for (idx, wChunk) in workoutChunks.enumerated() {
            let isFirst = (idx == 0)
            _ = try await backend.uploadGarminExportBatch(GarminImportBatch(
                connVersion: start.connVersion,
                workouts: wChunk,
                days: nil,
                windowStart: isFirst ? windowStart : nil,
                windowEnd: isFirst ? windowEnd : nil
            ))
            completed += 1
            await onProgress(0.35 + 0.55 * (Double(completed) / Double(totalSteps)))
        }

        for (idx, dChunk) in dayChunks.enumerated() {
            let isFirst = (idx == 0)
            _ = try await backend.uploadGarminExportBatch(GarminImportBatch(
                connVersion: start.connVersion,
                workouts: nil,
                days: dChunk,
                windowStart: isFirst ? windowStart : nil,
                windowEnd: isFirst ? windowEnd : nil
            ))
            completed += 1
            await onProgress(0.35 + 0.55 * (Double(completed) / Double(totalSteps)))
        }

        let finished = try await backend.finishGarminImport(
            connVersion: start.connVersion,
            skippedFiles: parsed.skippedFiles
        )
        await onProgress(1.0)
        return finished
    }

    static func chunk<T: Encodable>(_ items: [T], maxCount: Int, maxBytes: Int) -> [[T]] {
        guard !items.isEmpty else { return [] }
        let encoder = JSONEncoder()
        var chunks: [[T]] = []
        var current: [T] = []
        var currentBytes = 2

        for item in items {
            let itemBytes = (try? encoder.encode(item).count) ?? 512
            if !current.isEmpty && (current.count >= maxCount || currentBytes + itemBytes > maxBytes) {
                chunks.append(current)
                current = []
                currentBytes = 2
            }
            current.append(item)
            currentBytes += itemBytes + 1
        }
        if !current.isEmpty { chunks.append(current) }
        return chunks
    }
}
