import SwiftUI

/// iOS 27: the person shared only the past 30 days of Apple Health. Says what that means and the exact taps to share
/// everything (KROK cannot change it; only Settings can). Opens by itself once, and from the line on Home.
struct HistoryAccessView: View {
    @EnvironmentObject var model: AppModel

    var body: some View {
        let date = Copy.History.date(model.progress.limitedFrom ?? Date())
        VStack(alignment: .leading, spacing: 0) {
            Text(Copy.History.title)
                .headlineText()
                .foregroundStyle(Theme.ink)
                .accessibilityAddTraits(.isHeader)
                .padding(.top, 28)
            Text(Copy.History.body(date))
                .bodyText()
                .foregroundStyle(Theme.muted)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, 12)
            Text(Copy.History.stepsTitle)
                .bodyText(.semibold)
                .foregroundStyle(Theme.ink)
                .padding(.top, 20)
            VStack(alignment: .leading, spacing: 8) {
                ForEach(Array(Copy.History.steps.enumerated()), id: \.offset) { i, step in
                    HStack(alignment: .firstTextBaseline, spacing: 10) {
                        Text("\(i + 1).")
                            .bodyText(.semibold)
                            .foregroundStyle(Theme.ink)
                            .monospacedDigit()
                        Text(step)
                            .bodyText()
                            .foregroundStyle(Theme.ink)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .accessibilityElement(children: .combine)
                }
            }
            .padding(.top, 10)
            .accessibilityIdentifier("historyAccessSteps")
            Text(Copy.History.after)
                .smallText()
                .foregroundStyle(Theme.muted)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, 16)
            Button { model.showHistoryAccess = false } label: { Text(Copy.History.done) }
                .buttonStyle(PillButtonStyle())
                .accessibilityIdentifier("historyAccessDone")
                .padding(.top, 24)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, Theme.margin)
        .padding(.bottom, 16)
        .glassCard()
    }
}
