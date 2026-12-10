import SwiftUI

/// The message box and the optional "Email me about this" used by "Message us" and the top-user card.
/// The email field appears only when the box is ticked; nothing is sent until the person taps Send.
private struct FeedbackForm: View {
    let placeholder: String
    @Binding var text: String
    @Binding var wantsReply: Bool
    @Binding var email: String
    var focused: FocusState<Bool>.Binding

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            ZStack(alignment: .topLeading) {
                if text.isEmpty {
                    Text(placeholder)
                        .bodyText()
                        .foregroundStyle(Theme.muted)
                        .padding(.horizontal, 5)
                        .padding(.vertical, 8)
                        .accessibilityHidden(true)
                }
                TextEditor(text: $text)
                    .bodyText()
                    .foregroundStyle(Theme.ink)
                    .scrollContentBackground(.hidden)
                    .frame(minHeight: 110, maxHeight: 180)
                    .focused(focused)
                    .accessibilityLabel(placeholder)
                    .accessibilityIdentifier("feedbackText")
            }
            .padding(8)
            .background(Theme.ink.opacity(0.05), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            Text(Copy.Feedback.noHealthDetails)
                .smallText()
                .foregroundStyle(Theme.muted)
                .fixedSize(horizontal: false, vertical: true)
            Toggle(Copy.Feedback.emailToggle, isOn: $wantsReply)
                .bodyText()
                .foregroundStyle(Theme.ink)
                .tint(Theme.ink)
                .accessibilityIdentifier("feedbackWantsReply")
            if wantsReply {
                TextField(Copy.Feedback.emailPlaceholder, text: $email)
                    .bodyText()
                    .textContentType(.emailAddress)
                    .keyboardType(.emailAddress)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .padding(12)
                    .background(Theme.ink.opacity(0.05), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                    .accessibilityIdentifier("feedbackEmail")
            }
        }
    }
}

/// Shared rules for both forms.
enum FeedbackInput {
    static let maxChars = 2000
    static func trimmed(_ s: String) -> String { s.trimmingCharacters(in: .whitespacesAndNewlines) }
    /// A loose check only (the server checks again); an empty or missing address is fine when no reply is wanted.
    static func validEmail(_ s: String) -> Bool {
        let t = trimmed(s)
        guard t.count <= 254, let at = t.firstIndex(of: "@"), at != t.startIndex else { return false }
        let domain = t[t.index(after: at)...]
        return !t.contains(" ") && domain.contains(".") && !domain.hasSuffix(".") && !domain.hasPrefix(".")
    }
    static func canSend(text: String, wantsReply: Bool, email: String) -> Bool {
        let t = trimmed(text)
        return !t.isEmpty && t.count <= maxChars && (!wantsReply || validEmail(email))
    }
}

/// "Message us": from the ••• menu, the bottom of Home and the welcome screen (before sign-up too).
struct MessageUsView: View {
    @EnvironmentObject var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @State private var text = ""
    @State private var wantsReply = false
    @State private var email = ""
    @State private var sending = false
    @State private var sent = false
    @State private var error: String?
    @FocusState private var focused: Bool

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    if sent {
                        Text(Copy.Feedback.thanks)
                            .headlineText()
                            .foregroundStyle(Theme.ink)
                            .fixedSize(horizontal: false, vertical: true)
                            .padding(.top, 24)
                            .accessibilityIdentifier("feedbackThanks")
                    } else {
                        Text(Copy.Feedback.body)
                            .bodyText()
                            .foregroundStyle(Theme.muted)
                            .fixedSize(horizontal: false, vertical: true)
                        FeedbackForm(placeholder: Copy.Feedback.placeholder, text: $text, wantsReply: $wantsReply, email: $email, focused: $focused)
                        if let error {
                            Text(error).smallText().foregroundStyle(.red).accessibilityIdentifier("feedbackError")
                        }
                        Button(action: send) {
                            HStack(spacing: 10) {
                                if sending { ProgressView().tint(Theme.buttonText) }
                                Text(Copy.Feedback.send)
                            }
                        }
                        .buttonStyle(PillButtonStyle())
                        .disabled(sending || !FeedbackInput.canSend(text: text, wantsReply: wantsReply, email: email))
                        .accessibilityIdentifier("feedbackSend")
                    }
                }
                .padding(.horizontal, Theme.margin)
                .padding(.vertical, 16)
            }
            .background(Theme.background.ignoresSafeArea())
            .navigationTitle(Copy.Feedback.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button(sent ? Copy.Feedback.done : Copy.Feedback.cancel) { dismiss() }
                        .accessibilityIdentifier("feedbackClose")
                }
            }
            .onAppear { focused = true }
        }
    }

    private func send() {
        guard FeedbackInput.canSend(text: text, wantsReply: wantsReply, email: email) else {
            error = wantsReply && !FeedbackInput.validEmail(email) ? Copy.Feedback.badEmail : nil
            return
        }
        sending = true; error = nil
        Task {
            let ok = await model.sendFeedback(kind: "message", text: FeedbackInput.trimmed(text), replyEmail: wantsReply ? FeedbackInput.trimmed(email) : nil)
            sending = false
            if ok { sent = true; Haptics.success() } else { error = Copy.Feedback.failed }
        }
    }
}

/// The one-question card for top users: "What feature should we build next?". Shown on Home when the server asks.
struct TopUserAskView: View {
    @EnvironmentObject var model: AppModel
    @State private var text = ""
    @State private var wantsReply = false
    @State private var email = ""
    @State private var sending = false
    @State private var sent = false
    @State private var error: String?
    @FocusState private var focused: Bool

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                if sent {
                    Text(Copy.Feedback.thanks)
                        .headlineText()
                        .foregroundStyle(Theme.ink)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.top, 28)
                        .accessibilityIdentifier("feedbackThanks")
                    Button { model.showTopUserAsk = false } label: { Text(Copy.Feedback.done) }
                        .buttonStyle(PillButtonStyle())
                        .padding(.top, 20)
                        .accessibilityIdentifier("topUserDone")
                } else {
                    Text(Copy.Feedback.topTitle)
                        .headlineText()
                        .foregroundStyle(Theme.ink)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityAddTraits(.isHeader)
                        .padding(.top, 28)
                    Text(Copy.Feedback.topBody)
                        .bodyText()
                        .foregroundStyle(Theme.muted)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.top, 12)
                        .padding(.bottom, 16)
                    FeedbackForm(placeholder: Copy.Feedback.topPlaceholder, text: $text, wantsReply: $wantsReply, email: $email, focused: $focused)
                    if let error {
                        Text(error).smallText().foregroundStyle(.red).padding(.top, 8).accessibilityIdentifier("feedbackError")
                    }
                    Button(action: send) {
                        HStack(spacing: 10) {
                            if sending { ProgressView().tint(Theme.buttonText) }
                            Text(Copy.Feedback.send)
                        }
                    }
                    .buttonStyle(PillButtonStyle())
                    .disabled(sending || !FeedbackInput.canSend(text: text, wantsReply: wantsReply, email: email))
                    .padding(.top, 16)
                    .accessibilityIdentifier("feedbackSend")
                    Button { Task { await model.snoozeTopUserAsk() } } label: {
                        Text(Copy.Feedback.notNow)
                            .bodyText(.semibold)
                            .foregroundStyle(Theme.ink)
                            .frame(maxWidth: .infinity, minHeight: 48)
                            .contentShape(Rectangle())
                    }
                    .padding(.top, 8)
                    .disabled(sending)
                    .accessibilityIdentifier("topUserNotNow")
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, Theme.margin)
            .padding(.bottom, 16)
        }
        .scrollDismissesKeyboard(.interactively)
        .background(Theme.background.ignoresSafeArea())
        // A full sheet (not a glass card of fixed height) so the keyboard never covers the text box.
        .presentationDetents([.large])
    }

    private func send() {
        guard FeedbackInput.canSend(text: text, wantsReply: wantsReply, email: email) else {
            error = wantsReply && !FeedbackInput.validEmail(email) ? Copy.Feedback.badEmail : nil
            return
        }
        sending = true; error = nil; focused = false
        Task {
            let ok = await model.sendFeedback(kind: "top_user", text: FeedbackInput.trimmed(text), replyEmail: wantsReply ? FeedbackInput.trimmed(email) : nil)
            sending = false
            if ok { sent = true; Haptics.success() } else { error = Copy.Feedback.failed }
        }
    }
}
