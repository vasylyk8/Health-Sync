import SwiftUI

/// "Help us build a better KROK": shown once over the account page (before Sign in with Apple) and once to existing users.
/// Both answers are equally easy; nothing is pre-selected. The server records the answer with the notice version.
struct InsightsConsentView: View {
    @EnvironmentObject var model: AppModel
    @State private var showDetails = false
    @State private var sending = false

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    Text(Copy.Insights.title)
                        .headlineText()
                        .foregroundStyle(Theme.ink)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityAddTraits(.isHeader)
                        .padding(.top, 40)
                    Text(Copy.Insights.body)
                        .bodyText()
                        .foregroundStyle(Theme.muted)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.top, 12)
                    Button {
                        showDetails = true
                        model.noteInsightsDetailsOpened()
                    } label: {
                        Text(Copy.Insights.whatsIncluded)
                            .bodyText(.semibold)
                            .foregroundStyle(Theme.ink)
                            .frame(minHeight: 44)
                    }
                    .padding(.top, 8)
                    .accessibilityIdentifier("insightsDetails")
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .scrollBounceBehavior(.basedOnSize)
            Button { answer(true) } label: {
                HStack(spacing: 10) {
                    if sending { ProgressView().tint(Theme.buttonText) }
                    Text(Copy.Insights.yes)
                }
            }
            .buttonStyle(PillButtonStyle())
            .accessibilityIdentifier("insightsYes")
            Button { answer(false) } label: {
                Text(Copy.Insights.notNow)
                    .bodyText(.semibold)
                    .foregroundStyle(Theme.ink)
                    .frame(maxWidth: .infinity, minHeight: 48)
                    .contentShape(Rectangle())
            }
            .padding(.top, 8)
            .accessibilityIdentifier("insightsNotNow")
        }
        .padding(.horizontal, Theme.margin)
        .padding(.bottom, 16)
        .disabled(sending)
        .background(Theme.background.ignoresSafeArea())
        .sheet(isPresented: $showDetails) { InsightsDetailsView() }
    }

    private func answer(_ yes: Bool) {
        sending = true
        Task {
            await model.answerInsights(yes: yes)
            sending = false
        }
    }
}

/// The list behind "What's included", with the privacy policy.
struct InsightsDetailsView: View {
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                Section {
                    ForEach(Copy.Insights.included, id: \.self) { line in
                        Text(line).bodyText().foregroundStyle(Theme.ink)
                    }
                }
                Section {
                    Link(Copy.Insights.privacy, destination: Theme.privacyURL)
                        .accessibilityIdentifier("insightsPrivacy")
                }
            }
            .navigationTitle(Copy.Insights.detailsTitle)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) { Button(Copy.Insights.done) { dismiss() } }
            }
        }
    }
}
