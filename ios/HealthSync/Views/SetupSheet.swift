import SwiftUI
import UIKit

/// Consent (always first, naming the company and the data), then Sign in with Apple if needed, then the assistant's own
/// KROK listing. Closes itself once the assistant connects.
struct SetupSheet: View {
    let provider: AIProvider
    @EnvironmentObject var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @State private var webPage: WebPage?
    @State private var consented = false
    @State private var confirmDisconnect = false
    @State private var signInError: String?
    /// Set while the person is connecting: once the assistant connects, the sheet shows the check mark and closes itself
    /// instead of jumping to the connected page.
    @State private var waitingForSetUp = false

    private enum Screen: Equatable { case consent, connected, plugin, signInFirst }

    /// Pages fade in with a short rise and fade out in place.
    private static let pageTransition = AnyTransition.asymmetric(
        insertion: .opacity.combined(with: .offset(y: 14)),
        removal: .opacity)

    private var screen: Screen {
        if model.isSetUp(provider) && !waitingForSetUp { return .connected }
        // App Review 5.1.2(i): nothing is shared with an AI company before the person allows it here.
        if !consented { return .consent }
        // The assistant's listing finds the data through the Apple Account.
        return model.appleAccountLinked ? .plugin : .signInFirst
    }

    private var title: String {
        switch screen {
        case .consent: return Copy.Sheet.consentTitle(provider.name)
        case .connected: return Copy.Sheet.connectedTitle(provider.name)
        case .plugin, .signInFirst: return Copy.Sheet.connectTitle(provider.name)
        }
    }

    var body: some View {
        VStack(spacing: 0) {
            header
            switch screen {
            case .consent: consentView.transition(Self.pageTransition)
            case .connected: connectedView.transition(Self.pageTransition)
            case .plugin: pluginView.transition(Self.pageTransition)
            case .signInFirst: signInFirstView.transition(Self.pageTransition)
            }
        }
        .motion(Motion.smooth, value: screen)
        .padding(.horizontal, Theme.margin)
        .background(Theme.background.ignoresSafeArea())
        .presentationDragIndicator(.visible)
        .presentationCornerRadius(Theme.sheetRadius)
        .presentationBackground(Theme.background)
        .fullScreenCover(item: $webPage) { page in
            SafariView(url: page.url).ignoresSafeArea()
        }
        .onAppear {
            consented = model.hasAIConsent(provider)
            waitingForSetUp = consented && !model.isSetUp(provider)
        }
    }

    private var header: some View {
        SheetHeader(title: title) { dismiss() }
    }

    // MARK: Consent

    private var consentView: some View {
        VStack(spacing: 0) {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    Text(Copy.Sheet.consentLead(provider.name, provider.company))
                        .bodyText()
                        .foregroundStyle(Theme.ink)
                        .fixedSize(horizontal: false, vertical: true)
                    VStack(alignment: .leading, spacing: 10) {
                        ForEach(Copy.Sheet.consentItems, id: \.self) { item in
                            HStack(alignment: .firstTextBaseline, spacing: 10) {
                                Text("•").bodyText().foregroundStyle(Theme.muted).accessibilityHidden(true)
                                Text(item)
                                    .bodyText()
                                    .foregroundStyle(Theme.ink)
                                    .fixedSize(horizontal: false, vertical: true)
                            }
                        }
                    }
                    .accessibilityElement(children: .combine)
                    .accessibilityIdentifier("consentItems")
                    Text(Copy.Sheet.consentRecipient(provider.name, provider.company))
                        .bodyText()
                        .foregroundStyle(Theme.ink)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("consentRecipient")
                    Text(Copy.Sheet.consentControl)
                        .bodyText()
                        .foregroundStyle(Theme.muted)
                        .fixedSize(horizontal: false, vertical: true)
                    VStack(alignment: .leading, spacing: 8) {
                        Link(Copy.Sheet.companyPrivacy(provider.company), destination: provider.privacyURL)
                        Link(Copy.Sheet.krokPrivacy, destination: Theme.privacyURL)
                    }
                    .smallText()
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.top, 24)
            }
            .scrollBounceBehavior(.basedOnSize)
            VStack(spacing: 12) {
                Button(action: allow) {
                    HStack(spacing: 10) {
                        if model.busy { ProgressView().tint(Theme.buttonText) }
                        Text(Copy.Sheet.allow)
                    }
                }
                .buttonStyle(PillButtonStyle())
                .disabled(model.busy)
                .accessibilityIdentifier("consentContinue")
                Button(Copy.Sheet.dontAllow) { dismiss() }
                    .buttonStyle(PillButtonStyle(kind: .secondary))
                    .disabled(model.busy)
                    .accessibilityIdentifier("consentDecline")
            }
            .padding(.vertical, 16)
        }
    }

    /// Records the consent, then continues to Sign in with Apple or the assistant's listing.
    private func allow() {
        model.recordAIConsent(provider)
        waitingForSetUp = true
        consented = true
    }

    private var waitingRow: some View {
        HStack(spacing: 12) {
            if model.isSetUp(provider) {
                CheckBadge()
                    .transition(.scale(scale: 0.4).combined(with: .opacity))
                Text(Copy.Sheet.isSetUp(provider.name))
                    .bodyText(.semibold)
                    .foregroundStyle(Theme.ink)
            } else {
                ProgressView()
                Text(Copy.Sheet.waiting(provider.name))
                    .smallText()
                    .foregroundStyle(Theme.muted)
            }
        }
        .frame(maxWidth: .infinity, minHeight: Theme.pillHeight)
        .background(Theme.surface, in: Capsule())
        .motion(Motion.bouncy, value: model.isSetUp(provider))
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("waitingRow")
    }

    // MARK: Plugin (the assistant lists KROK itself)

    /// Open the listing, connect, sign in with Apple. The sheet closes once the assistant starts using KROK.
    private var pluginView: some View {
        VStack(spacing: 0) {
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    OAuthStep(number: 1, title: Copy.Sheet.pluginOpenTitle(provider.name), detail: nil, isLast: false) {
                        Button(action: openPlugin) {
                            Label(Copy.Sheet.pluginOpenButton(provider.name), systemImage: "arrow.up.right")
                                .labelStyle(TrailingIconLabelStyle())
                        }
                        .buttonStyle(StepActionStyle(filled: true))
                        .accessibilityIdentifier("openPlugin")
                    }
                    OAuthStep(number: 2, title: Copy.Sheet.pluginConnectTitle, detail: Copy.Sheet.pluginConnectDetail, isLast: false) {
                        EmptyView()
                    }
                    OAuthStep(number: 3, title: Copy.Sheet.oauthSignInTitle, detail: model.isReviewDemo ? Copy.Review.oauthDetail : Copy.Sheet.oauthSignInDetail, isLast: true) {
                        EmptyView()
                    }
                }
                .padding(.top, 8)
                .padding(.bottom, 16)
            }
            .scrollBounceBehavior(.basedOnSize)
            waitingRow
                .padding(.bottom, 16)
        }
        .closesWhenSetUp(provider: provider) { dismiss() }
    }

    /// The assistant's own app when it is installed and claims the link; otherwise the in-app browser, so KROK
    /// never hands the person over to Safari.
    private func openPlugin() {
        let url = provider.pluginURL
        Task { @MainActor in
            let opened = await UIApplication.shared.open(url, options: [.universalLinksOnly: true])
            if !opened { webPage = WebPage(url: url) }
        }
    }

    /// For accounts made before Sign in with Apple was required. Once linked, the sheet moves on to the plugin steps.
    private var signInFirstView: some View {
        VStack(spacing: 0) {
            ScrollView {
                VStack(alignment: .leading, spacing: 8) {
                    Text(Copy.Sheet.pluginSignInTitle)
                        .bodyText(.semibold)
                        .foregroundStyle(Theme.ink)
                        .accessibilityAddTraits(.isHeader)
                    Text(Copy.Sheet.pluginSignInBody(provider.name))
                        .bodyText()
                        .foregroundStyle(Theme.muted)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.top, 24)
            }
            .scrollBounceBehavior(.basedOnSize)
            VStack(spacing: 12) {
                if let signInError {
                    Label(signInError, systemImage: "exclamationmark.triangle.fill")
                        .smallText()
                        .foregroundStyle(Theme.ink)
                        .multilineTextAlignment(.center)
                        .accessibilityIdentifier("signInError")
                }
                AppleSignInButton()
            }
            .padding(.vertical, 16)
        }
        // The app-level alert sits underneath this sheet, so show a failed sign-in here instead.
        .onChange(of: model.errorMessage) { _, message in
            guard let message else { return }
            signInError = message
            model.errorMessage = nil
        }
    }

    // MARK: Connected

    private var connectedView: some View {
        VStack(spacing: 0) {
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    Text(Copy.Sheet.connectedLead(provider.name))
                        .smallText()
                        .foregroundStyle(Theme.muted)
                        .fixedSize(horizontal: false, vertical: true)
                    Text(Copy.Sheet.askYourAI)
                        .tracking(4.5)
                        .smallText(.semibold)
                        .foregroundStyle(Theme.muted)
                        .padding(.top, 32)
                        .padding(.bottom, 16)
                    VStack(alignment: .trailing, spacing: 10) {
                        ForEach(exampleQuestions, id: \.self) { question in
                            Text(question)
                                .bodyText()
                                .foregroundStyle(Theme.ink)
                                .fixedSize(horizontal: false, vertical: true)
                                .padding(.horizontal, 16)
                                .padding(.vertical, 12)
                                .background(
                                    Theme.surface,
                                    in: UnevenRoundedRectangle(topLeadingRadius: 20, bottomLeadingRadius: 20, bottomTrailingRadius: 6, topTrailingRadius: 20, style: .continuous))
                                .frame(maxWidth: 300, alignment: .trailing)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .trailing)
                }
                .padding(.top, 8)
            }
            .scrollBounceBehavior(.basedOnSize)
            Button(Copy.Sheet.disconnect(provider.name)) { confirmDisconnect = true }
                .buttonStyle(PillButtonStyle(kind: .secondary))
                .accessibilityIdentifier("disconnect")
                .padding(.vertical, 16)
        }
        .confirmationDialog(Copy.Sheet.disconnectTitle(provider.name), isPresented: $confirmDisconnect, titleVisibility: .visible) {
            Button(Copy.Sheet.disconnectConfirm, role: .destructive) {
                Task {
                    await model.disconnect(provider)
                    dismiss()
                }
            }
        } message: {
            Text(Copy.Sheet.disconnectMessage(provider.name))
        }
    }

    /// Example questions: the race question first when a goal is set, then general ones.
    private var exampleQuestions: [String] {
        var list = Copy.Sheet.exampleQuestions
        if let edition = model.edition, let goal = model.goalSeconds {
            list.insert(edition.prompt(SpecialEdition.timeText(seconds: goal)), at: 0)
        }
        return list.filter { !$0.isEmpty }
    }
}

/// One step of the connect sheet: a numbered dot joined to the next one by a line.
private struct OAuthStep<Content: View>: View {
    let number: Int
    let title: String
    let detail: String?
    let isLast: Bool
    @ViewBuilder let content: () -> Content

    var body: some View {
        HStack(alignment: .top, spacing: 16) {
            Text("\(number)")
                .smallText(.semibold)
                .foregroundStyle(Theme.onInk)
                .frame(width: 28, height: 28)
                .background(Theme.ink, in: Circle())
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                    .bodyText(.semibold)
                    .foregroundStyle(Theme.ink)
                    .accessibilityAddTraits(.isHeader)
                if let detail {
                    Text(detail)
                        .smallText()
                        .foregroundStyle(Theme.muted)
                        .fixedSize(horizontal: false, vertical: true)
                }
                content()
                    .padding(.top, 12)
            }
            .padding(.bottom, isLast ? 0 : 28)
        }
        .background(alignment: .topLeading) {
            if !isLast {
                // The line from this dot down to the next one.
                Rectangle()
                    .fill(Theme.track)
                    .frame(width: 2)
                    .padding(.top, 36)
                    .padding(.leading, 13)
                    .padding(.bottom, 6)
            }
        }
        .staggeredReveal(index: number - 1)
    }
}

/// Title first, then the icon (the arrow of "Open in Claude").
private struct TrailingIconLabelStyle: LabelStyle {
    func makeBody(configuration: Configuration) -> some View {
        HStack(spacing: 8) {
            configuration.title
            configuration.icon
        }
    }
}

private extension View {
    /// Waits for the assistant to start using the connection, then closes the sheet with a short confirmation.
    func closesWhenSetUp(provider: AIProvider, dismiss: @escaping () -> Void) -> some View {
        modifier(ClosesWhenSetUp(provider: provider, dismiss: dismiss))
    }
}

private struct ClosesWhenSetUp: ViewModifier {
    let provider: AIProvider
    let dismiss: () -> Void
    @EnvironmentObject var model: AppModel

    func body(content: Content) -> some View {
        content
            .task { await model.waitUntilSetUp(provider) }
            .onChange(of: model.isSetUp(provider)) { _, isSetUp in
                guard isSetUp else { return }
                Haptics.success()
                Task {
                    try? await Task.sleep(for: .seconds(1.5))
                    dismiss()
                }
            }
    }
}
