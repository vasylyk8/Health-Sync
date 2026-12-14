import Foundation

/// The one status line under the KROK logo on the new Home (docs/integrations/plans/connections-hub.md, "Home").
/// While nothing needs the person it rotates through the sync state and a few facts; anything that needs them stops the
/// rotation and stays, in orange, until it is fixed. Same rules as today's Home (SyncStatus.lines): nothing it warns about is lost.
struct HomeStatus: Equatable {
    enum Tone: Equatable { case ok, neutral, problem }
    /// What a tap does: show the full status text, open the history-access steps, or open Connections.
    enum Tap: Equatable { case detail(title: String, text: String), history, connections }

    var tone: Tone
    /// Shown one at a time, a few seconds each; a problem has one.
    var texts: [String]
    var tap: Tap?

    struct Inputs: Equatable {
        struct FirstSync: Equatable { var headline: String; var estimate: String }
        /// First sync still running (and its words), or not started.
        var firstSync: FirstSync?
        /// During the first sync: recent workouts can already be asked about.
        var recentReady = false
        var notStarted = false
        var noData = false
        var syncIssue: String?
        var limitedFrom: String?
        /// The first service that needs the person ("Intervals.icu").
        var needsYou: String?
        var lines: SyncStatus.Lines
        var facts: [String] = []
    }

    static func make(_ i: Inputs) -> HomeStatus {
        // Warnings first: a sync that stopped or history the AI can't see is never hidden behind the first-sync progress.
        if let issue = i.syncIssue {
            return HomeStatus(tone: .problem, texts: [Copy.StatusLine.tapForDetails(Copy.Home.waitingToSync)], tap: .detail(title: Copy.Home.waitingToSync, text: issue))
        }
        if let from = i.limitedFrom { return HomeStatus(tone: .problem, texts: [Copy.StatusLine.limited(from)], tap: .history) }
        if let first = i.firstSync {
            let ready = i.recentReady ? [Copy.StatusLine.recentReady] : []
            return HomeStatus(tone: .neutral, texts: [first.headline, "\(first.estimate) · \(Copy.Home.keepOpen)"] + ready, tap: nil)
        }
        if i.notStarted { return HomeStatus(tone: .neutral, texts: [Copy.Home.gettingReady], tap: nil) }
        if i.noData { return HomeStatus(tone: .problem, texts: [Copy.Home.noData], tap: .detail(title: Copy.Home.noData, text: Copy.Home.noDataDetail)) }
        if let name = i.needsYou { return HomeStatus(tone: .problem, texts: [Copy.StatusLine.needsYou(name)], tap: .connections) }
        if i.lines.title == Copy.Home.waitingToSync {
            return HomeStatus(tone: .problem, texts: [Copy.StatusLine.tapForDetails(Copy.Home.waitingToSync)], tap: .detail(title: i.lines.title, text: i.lines.detail))
        }
        let state = "\(i.lines.title) · \(i.lines.detail.prefix(1).lowercased())\(i.lines.detail.dropFirst())"
        let tone: Tone = i.lines.title == Copy.Home.upToDate ? .ok : .neutral
        return HomeStatus(tone: tone, texts: [state] + i.facts.prefix(4), tap: .detail(title: i.lines.title, text: i.lines.detail))
    }

    /// "2,839 days of history": the facts the big number used to cycle through.
    static func facts(_ metrics: [HeroMetric]) -> [String] {
        metrics.filter { $0.value.rounded() >= 1 }.map { m in
            let spec = NumberSpec.make(for: m.value, wholeNumber: m.wholeNumber)
            return "\(spec.text(m.value))\(spec.unit) \(m.label)"
        }
    }
}
