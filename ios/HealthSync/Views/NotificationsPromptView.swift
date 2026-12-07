import SwiftUI

/// Asked once on Home after an assistant is connected, before Apple's own permission prompt. Feature news needs its own
/// tick, which starts off.
struct NotificationsPromptView: View {
    @EnvironmentObject var model: AppModel
    @State private var news = false
    @State private var sending = false

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    Text(Copy.Notifications.title)
                        .headlineText()
                        .foregroundStyle(Theme.ink)
                        .accessibilityAddTraits(.isHeader)
                        .padding(.top, 40)
                    Text(Copy.Notifications.body)
                        .bodyText()
                        .foregroundStyle(Theme.muted)
                        .padding(.top, 12)
                    ForEach(Copy.Notifications.reasons, id: \.self) { reason in
                        Label {
                            Text(reason).bodyText().foregroundStyle(Theme.ink).fixedSize(horizontal: false, vertical: true)
                        } icon: {
                            Image(systemName: "checkmark").foregroundStyle(Theme.ink)
                        }
                        .padding(.top, 12)
                    }
                    Toggle(isOn: $news) {
                        Text(Copy.Notifications.news).bodyText().foregroundStyle(Theme.ink)
                    }
                    .padding(.top, 28)
                    .accessibilityIdentifier("notificationsNews")
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .scrollBounceBehavior(.basedOnSize)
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
        .padding(.horizontal, Theme.margin)
        .padding(.bottom, 16)
        .disabled(sending)
        .background(Theme.background.ignoresSafeArea())
    }

    private func answer(_ allow: Bool) {
        sending = true
        Task {
            await model.answerNotifications(allow: allow, news: news)
            sending = false
        }
    }
}
