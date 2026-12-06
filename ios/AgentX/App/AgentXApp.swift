import SwiftUI

@main
struct AgentXApp: App {
    @Environment(\.scenePhase) private var scenePhase
    @StateObject private var session = SessionStore()

    var body: some Scene {
        WindowGroup {
            RootView()
                .environmentObject(session)
                .onChange(of: scenePhase) { newPhase in
                    if newPhase == .active {
                        session.handleDidBecomeActive()
                    }
                }
        }
    }
}
