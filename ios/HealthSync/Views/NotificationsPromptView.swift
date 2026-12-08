import SwiftUI

/// Asked once on Home after an assistant is connected, as a half-height card before Apple's own permission prompt.
/// One choice covers workout nudges, sync alerts and feature news; the text names all three.
struct NotificationsPromptView: View {
    @EnvironmentObject var model: AppModel
    @State private var sending = false

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(Copy.Notifications.title)
                .headlineText()
                .foregroundStyle(Theme.ink)
                .accessibilityAddTraits(.isHeader)
                .padding(.top, 32)
            Text(Copy.Notifications.body)
                .bodyText()
                .foregroundStyle(Theme.muted)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, 12)
            Spacer(minLength: 24)
            Button { answer(true) } label: { Text(Copy.Notifications.allow) }
                .buttonStyle(PillButtonStyle())
                .accessibilityIdentifier("notificationsAllow")
            Button { answer(false) } label: {
                Text(Copy.Notifications.notNow)
                    .bodyText(.semibold)
                    .foregroundStyle(Theme.ink)
                    .frame(maxWidth: .infinity, minHeight: 48)
                    .contentShape(Rectangle())
            }
            .padding(.top, 8)
            .accessibilityIdentifier("notificationsNotNow")
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, Theme.margin)
        .padding(.bottom, 16)
        .disabled(sending)
        .background(Theme.background.ignoresSafeArea())
        .presentationDetents([.medium])
        .presentationDragIndicator(.hidden)
    }

    private func answer(_ allow: Bool) {
        sending = true
        Task {
            await model.answerNotifications(allow: allow)
            sending = false
        }
    }
}
