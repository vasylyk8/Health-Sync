import SwiftUI
import UIKit

/// Apple Watch (Connections, Data out): workouts the person's AI designs go to the Workout app on their Watch.
/// There is nothing to connect here: the screen shows how to ask, the one-time Apple permission, and what is waiting.
/// Sending happens by asking the AI (docs/integrations/apple-watch-workouts.md); the phone picks the workout up while KROK is open.
struct WatchSheet: View {
    @EnvironmentObject var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @State private var copied: String?

    private var prompts: [(id: String, text: String, note: String?)] {
        [("run", Copy.Watch.promptRun, Copy.Watch.promptRunNote), ("bike", Copy.Watch.promptBike, nil), ("swap", Copy.Watch.promptSwap, nil)]
    }

    var body: some View {
        NavigationStack {
            Form {
                Section { header.plainFormRow() }
                Section {
                    ForEach(prompts, id: \.id) { prompt in promptCard(prompt) }
                } header: {
                    Text(Copy.Watch.tryAsking)
                }
                permissionSection
                Section {
                    Text(Copy.Watch.notice).captionText().foregroundStyle(Theme.muted).plainFormRow()
                }
            }
            .navigationTitle(Copy.Watch.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) { Button(Copy.Watch.done) { dismiss() }.accessibilityIdentifier("watchDone") }
            }
        }
        .task {
            model.reportScreen("apple_watch")
            await model.refreshStatus()
            await model.refreshWatchPermission()
        }
    }

    @ViewBuilder private var header: some View {
        if model.watchPermission == .allowed {
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 10) {
                    Image(systemName: "checkmark.circle.fill").foregroundStyle(Color.green).accessibilityHidden(true)
                    Text(Copy.Watch.allowed).bodyText(.semibold)
                }
                if model.watchWaiting > 0 {
                    Text(Copy.Watch.waiting(model.watchWaiting)).smallText().foregroundStyle(Color.orange)
                        .accessibilityIdentifier("watchWaiting")
                }
                Text(Copy.Watch.intro).smallText().foregroundStyle(Theme.muted)
            }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("watchStatus")
        } else {
            Text(Copy.Watch.intro).bodyText().foregroundStyle(Theme.ink)
        }
    }

    private func promptCard(_ prompt: (id: String, text: String, note: String?)) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("“\(prompt.text)”").bodyText()
            HStack {
                if let note = prompt.note { Text(note).captionText().foregroundStyle(Theme.muted) }
                Spacer()
                Button(copied == prompt.id ? Copy.Watch.copied : Copy.Watch.copy) {
                    UIPasteboard.general.string = prompt.text
                    model.reportAction("watch_copy")
                    copied = prompt.id
                }
                .buttonStyle(.plain)
                .glassCapsule()
                .accessibilityIdentifier("watchCopy.\(prompt.id)")
            }
        }
        .padding(.vertical, 4)
    }

    @ViewBuilder private var permissionSection: some View {
        switch model.watchPermission {
        case .notAsked:
            Section {
                Text(Copy.Watch.oneTimeBody).smallText().foregroundStyle(Theme.muted).plainFormRow()
                Button(Copy.Watch.allow) { Task { await model.allowWatch() } }
                    .buttonStyle(PillButtonStyle())
                    .plainFormRow()
                    .accessibilityIdentifier("watchAllow")
            } header: {
                Text(Copy.Watch.oneTime)
            }
        case .denied:
            Section {
                Text(Copy.Watch.denied).smallText().foregroundStyle(Theme.muted).plainFormRow()
                Button(Copy.Watch.openSettings) {
                    if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
                }
                .buttonStyle(PillButtonStyle(kind: .secondary))
                .plainFormRow()
            }
        case .unsupported:
            Section { Text(Copy.Watch.unsupported).smallText().foregroundStyle(Theme.muted).plainFormRow() }
        case .allowed, .unknown:
            EmptyView()
        }
    }
}
