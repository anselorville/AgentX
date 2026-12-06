import SwiftUI

struct RootView: View {
    @EnvironmentObject private var session: SessionStore

    var body: some View {
        Group {
            switch session.phase {
            case .launching:
                ZStack {
                    AXTheme.background.ignoresSafeArea()
                    VStack(spacing: 16) {
                        BrandMark(size: 72)
                        Text(Brand.displayName)
                            .font(.title2.weight(.semibold))
                            .foregroundColor(AXTheme.primaryText)
                        Text("正在确认会话…")
                            .font(.body)
                            .foregroundColor(AXTheme.secondaryText)
                    }
                    .accessibilityElement(children: .combine)
                    .accessibilityLabel("正在确认会话")
                }
            case .signedOut:
                LoginView()
            case .signedIn:
                MainTabView()
            }
        }
        .task {
            await session.restore()
        }
    }
}
