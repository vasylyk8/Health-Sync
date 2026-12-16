import SwiftUI

/// Shared rules for the feedback cards.
enum FeedbackInput {
    static let maxChars = 2000
    static func trimmed(_ s: String) -> String { s.trimmingCharacters(in: .whitespacesAndNewlines) }
    /// A loose check only (the server checks again).
    static func validEmail(_ s: String) -> Bool {
        let t = trimmed(s)
        guard t.count <= 254, let at = t.firstIndex(of: "@"), at != t.startIndex else { return false }
        let domain = t[t.index(after: at)...]
        return !t.contains(" ") && domain.contains(".") && !domain.hasSuffix(".") && !domain.hasPrefix(".")
    }
    static func canSend(text: String) -> Bool {
        let t = trimmed(text)
        return !t.isEmpty && t.count <= maxChars
    }
}

/// One glass card (the same see-through card as the notifications and "Help us build a better KROK" asks).
/// "Message us" (`emailWithMessage`): one step with two required fields, message and email, then "Thank you".
/// Top-user card: write the message → "Thank you" with an optional email for a reply → done.
private struct FeedbackCard: View {
    @EnvironmentObject var model: AppModel
    let kind: String
    let title: String
    let prompt: String
    let placeholder: String
    let secondary: String
    let focusOnAppear: Bool
    var emailWithMessage = false
    let onSecondary: () -> Void
    let onClose: () -> Void

    private enum Step { case write, askEmail, emailSaved, thanks }
    @State private var step = Step.write
    @State private var text = ""
    @State private var email = ""
    @State private var messageId: String?
    @State private var busy = false
    @State private var error: String?
    private enum Field: Hashable { case text, email }
    @FocusState private var focused: Field?

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            switch step {
            case .write: writeStep
            case .askEmail: emailStep
            case .thanks:
                heading(Copy.Feedback.thanks).accessibilityIdentifier("feedbackThanks")
                Button(action: onClose) { Text(Copy.Feedback.done) }
                    .buttonStyle(PillButtonStyle())
                    .padding(.top, 24)
                    .accessibilityIdentifier("feedbackDone")
            case .emailSaved:
                heading(Copy.Feedback.emailSaved).accessibilityIdentifier("feedbackEmailSaved")
                Button(action: onClose) { Text(Copy.Feedback.done) }
                    .buttonStyle(PillButtonStyle())
                    .padding(.top, 24)
                    .accessibilityIdentifier("feedbackDone")
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, Theme.margin)
        .padding(.bottom, 16)
        .glassCard()
        .onAppear { if focusOnAppear { focused = .text } }
    }

    @ViewBuilder private var writeStep: some View {
        heading(title)
        Text(prompt)
            .bodyText()
            .foregroundStyle(Theme.muted)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.top, 8)
        field(placeholder, text: $text, id: "feedbackText", multiline: true)
            .padding(.top, 16)
        if emailWithMessage {
            field(Copy.Feedback.emailPlaceholder, text: $email, id: "feedbackEmail", multiline: false)
                .padding(.top, 12)
        }
        errorLine
        primary(Copy.Feedback.send, enabled: canSendNow, id: "feedbackSend", action: send)
        secondaryButton(secondary, id: "feedbackSecondary", action: onSecondary)
    }

    @ViewBuilder private var emailStep: some View {
        heading(Copy.Feedback.thanks).accessibilityIdentifier("feedbackThanks")
        Text(Copy.Feedback.emailAsk)
            .bodyText()
            .foregroundStyle(Theme.muted)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.top, 8)
        field(Copy.Feedback.emailPlaceholder, text: $email, id: "feedbackEmail", multiline: false)
            .padding(.top, 16)
        errorLine
        primary(Copy.Feedback.sendEmail, enabled: FeedbackInput.validEmail(email), id: "feedbackSendEmail", action: saveEmail)
        secondaryButton(Copy.Feedback.done, id: "feedbackDone", action: onClose)
    }

    private func heading(_ s: String) -> some View {
        Text(s)
            .titleText()
            .foregroundStyle(Theme.ink)
            .fixedSize(horizontal: false, vertical: true)
            .accessibilityAddTraits(.isHeader)
            .padding(.top, 28)
    }

    @ViewBuilder private func field(_ label: String, text: Binding<String>, id: String, multiline: Bool) -> some View {
        Group {
            if multiline {
                TextField(label, text: text, axis: .vertical)
                    .lineLimit(3...6)
            } else {
                TextField(label, text: text)
                    .textContentType(.emailAddress)
                    .keyboardType(.emailAddress)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .submitLabel(.send)
                    .onSubmit {
                        if emailWithMessage { send() } else if FeedbackInput.validEmail(email) { saveEmail() }
                    }
            }
        }
        .bodyText()
        .foregroundStyle(Theme.ink)
        .focused($focused, equals: multiline ? .text : .email)
        .padding(14)
        .background(Theme.ink.opacity(0.06), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .accessibilityIdentifier(id)
    }

    @ViewBuilder private var errorLine: some View {
        if let error {
            Text(error).smallText().foregroundStyle(.red).padding(.top, 8).accessibilityIdentifier("feedbackError")
        }
    }

    private func primary(_ label: String, enabled: Bool, id: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 10) {
                if busy { ProgressView().tint(Theme.buttonText) }
                Text(label)
            }
        }
        .buttonStyle(PillButtonStyle())
        .disabled(busy || !enabled)
        .padding(.top, 20)
        .accessibilityIdentifier(id)
    }

    private func secondaryButton(_ label: String, id: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(label)
                .bodyText(.semibold)
                .foregroundStyle(Theme.ink)
                .frame(maxWidth: .infinity, minHeight: 48)
                .contentShape(Rectangle())
        }
        .padding(.top, 8)
        .disabled(busy)
        .accessibilityIdentifier(id)
    }

    private var canSendNow: Bool {
        FeedbackInput.canSend(text: text) && (!emailWithMessage || FeedbackInput.validEmail(email))
    }

    private func send() {
        guard canSendNow else { return }
        busy = true; error = nil
        let reply = emailWithMessage ? FeedbackInput.trimmed(email) : nil
        Task {
            let id = await model.sendFeedback(kind: kind, text: FeedbackInput.trimmed(text), replyEmail: reply)
            busy = false
            if let id {
                messageId = id
                text = ""
                if emailWithMessage { focused = nil }
                step = emailWithMessage ? .thanks : .askEmail
                Haptics.success()
            } else {
                error = Copy.Feedback.failed
            }
        }
    }

    private func saveEmail() {
        guard let messageId, FeedbackInput.validEmail(email) else { error = Copy.Feedback.badEmail; return }
        busy = true; error = nil
        Task {
            let ok = await model.addFeedbackEmail(id: messageId, email: FeedbackInput.trimmed(email))
            busy = false
            if ok { focused = nil; step = .emailSaved } else { error = Copy.Feedback.failed }
        }
    }
}

/// "Message us": the speech-bubble button left of the ••• menu on Home.
struct MessageUsView: View {
    @EnvironmentObject var model: AppModel

    var body: some View {
        FeedbackCard(kind: "message", title: Copy.Feedback.title, prompt: Copy.Feedback.body, placeholder: Copy.Feedback.placeholder,
                     secondary: Copy.Feedback.cancel, focusOnAppear: true, emailWithMessage: true,
                     onSecondary: { model.showMessageUs = false }, onClose: { model.showMessageUs = false })
    }
}

/// The one-question card for top users: "What should we build next?". Shown on Home when the server asks.
struct TopUserAskView: View {
    @EnvironmentObject var model: AppModel

    var body: some View {
        FeedbackCard(kind: "top_user", title: Copy.Feedback.topTitle, prompt: Copy.Feedback.topBody, placeholder: Copy.Feedback.topPlaceholder,
                     secondary: Copy.Feedback.notNow, focusOnAppear: false,
                     onSecondary: { Task { await model.snoozeTopUserAsk() } }, onClose: { model.showTopUserAsk = false })
    }
}
