import SwiftUI

struct MainTabView: View {
    @EnvironmentObject private var session: SessionStore
    @StateObject private var feed = FeedStore()
    @StateObject private var contacts = ContactsStore()
    @StateObject private var dmStore = DMStore()
    @StateObject private var notifications = NotificationsStore()

    @State private var selectedTab = 0
    @State private var showingCompose = false
    @State private var composePrefill: String = ""
    @State private var profilePath: ProfileRoute?
    @State private var openPostFromNotification: String?
    @State private var pendingDMHandle: String?

    var body: some View {
        TabView(selection: $selectedTab) {
            TimelineView(
                profilePath: $profilePath,
                showingCompose: $showingCompose,
                onStartDM: startDM,
                onComposeWithMention: startComposeMention
            )
            .environmentObject(feed)
            .environmentObject(contacts)
            .tabItem { Label("主页", image: selectedTab == 0 ? "AXTabHomeFill" : "AXTabHome") }
            .tag(0)

            SearchView(
                profilePath: $profilePath,
                onStartDM: startDM,
                onComposeWithMention: startComposeMention
            )
            .environmentObject(feed)
            .environmentObject(contacts)
            .tabItem { Label("搜索", image: selectedTab == 1 ? "AXTabSearchFill" : "AXTabSearch") }
            .tag(1)

            NotificationsView(openPostID: $openPostFromNotification, profilePath: $profilePath)
                .environmentObject(feed)
                .environmentObject(notifications)
                .tabItem { Label("通知", image: selectedTab == 2 ? "AXTabBellFill" : "AXTabBell") }
                .badge(notifications.unreadCount)
                .tag(2)

            MessagesView(
                profilePath: $profilePath,
                pendingHandle: $pendingDMHandle
            )
            .environmentObject(dmStore)
            .environmentObject(contacts)
            .tabItem { Label("私信", image: selectedTab == 3 ? "AXTabMessagesFill" : "AXTabMessages") }
            .badge(dmStore.totalUnreadCount)
            .tag(3)

            ProfileRootView(
                profilePath: $profilePath,
                onStartDM: startDM,
                onComposeWithMention: startComposeMention
            )
            .environmentObject(feed)
            .environmentObject(contacts)
            .tabItem { Label("我", image: selectedTab == 4 ? "AXTabProfileFill" : "AXTabProfile") }
            .tag(4)
        }
        .accentColor(AXTheme.accent)
        .onChange(of: selectedTab) { tab in
            if tab == 2 {
                Task { await notifications.markAllRead() }
            }
        }
        .sheet(isPresented: $showingCompose, onDismiss: { composePrefill = "" }) {
            ComposeView(mode: .post, prefillBody: composePrefill) { _ in
                Task {
                    await feed.reloadTimeline()
                    await notifications.reload()
                }
            }
            .environmentObject(session)
            .environmentObject(contacts)
        }
        .sheet(item: $profilePath) { route in
            NavigationView {
                ProfileView(
                    handle: route.handle,
                    isSelf: route.handle == session.identity?.handle,
                    profilePath: $profilePath,
                    onStartDM: { handle in
                        profilePath = nil
                        startDM(handle: handle)
                    },
                    onComposeWithMention: { handle in
                        profilePath = nil
                        startComposeMention(handle: handle)
                    }
                )
                .environmentObject(session)
                .environmentObject(contacts)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("关闭") { profilePath = nil }
                    }
                }
            }
            .navigationViewStyle(.stack)
        }
        .onAppear {
            feed.attach(session: session)
            contacts.attach(session: session)
            dmStore.attach(session: session)
            notifications.attach(session: session)
            Task {
                await feed.reloadAll()
                await contacts.reload()
                await dmStore.reloadThreads()
                await notifications.reload()
            }
        }
    }

    private func startDM(handle: String) {
        pendingDMHandle = handle
        selectedTab = 3
    }

    private func startComposeMention(handle: String) {
        composePrefill = "@\(handle) "
        showingCompose = true
    }
}

struct ProfileRoute: Identifiable, Hashable {
    var handle: String
    var id: String { handle }
}
