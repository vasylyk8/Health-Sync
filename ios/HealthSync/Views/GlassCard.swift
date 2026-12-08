import SwiftUI

/// A bottom card the height of its content, on the same see-through glass as Apple's own sign-in card.
/// iOS 26 gives partial-height sheets Liquid Glass when the content has no background of its own; earlier
/// versions get the closest system material.
struct GlassCard: ViewModifier {
    @State private var height: CGFloat = 300

    func body(content: Content) -> some View {
        content
            .fixedSize(horizontal: false, vertical: true)
            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
            .presentationDetents([.height(height)])
            .presentationDragIndicator(.hidden)
            .presentationCornerRadius(Theme.sheetRadius)
            .modifier(GlassBackground())
    }
}

private struct GlassBackground: ViewModifier {
    func body(content: Content) -> some View {
        if #available(iOS 26, *) {
            content
        } else {
            content.presentationBackground(.thinMaterial)
        }
    }
}

extension View {
    func glassCard() -> some View { modifier(GlassCard()) }
}
