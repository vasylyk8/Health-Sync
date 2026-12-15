import XCTest
@testable import HealthSync

/// Backend whose sign-in can be made to fail (offline, server error).
final class StubBackend: Backend, @unchecked Sendable {
    struct ProductEvent: Equatable { let name: String; let outcome: String?; let durationMs: Int? }
    private let productEventsQueue = DispatchQueue(label: "StubBackend.productEvents")
    private var productEventStorage: [ProductEvent] = []
    var productEvents: [ProductEvent] { productEventsQueue.sync { productEventStorage } }
    var productEventError: Error?
    func recordProductEvent(name: String, appVersion: String, outcome: String?, durationMs: Int?) async throws {
        if let productEventError { throw productEventError }
        productEventsQueue.sync {
            productEventStorage.append(ProductEvent(name: name, outcome: outcome, durationMs: durationMs))
        }
    }
    var signInError: Error?
    var registerError: Error?
    var appleLinked = false
    var appleLinkError: Error?
    var appleRestoreChoices: [Bool] = []
    var freshAccountChoices: [String?] = []
    /// The account the person ends up in after Sign in with Apple (a restore changes it).
    var uid = "stub-user"
    var restoredUid: String?
    func hasAppleAccount() async -> Bool { appleLinked }
    func linkAppleAccount(_ result: AppleSignInResult, allowExistingAccount: Bool, replacingFreshAccount freshUid: String?) async throws {
        appleRestoreChoices.append(allowExistingAccount)
        freshAccountChoices.append(freshUid)
        if let restoredUid, freshUid != nil { uid = restoredUid }
        if let appleLinkError { throw appleLinkError }
        appleLinked = true
    }
    func signIn() async throws -> String {
        if let signInError { throw signInError }
        return uid
    }
    var registerCalls = 0
    func registerDevice(timeZone: String) async throws { registerCalls += 1; if let registerError { throw registerError } }
    func createLink(provider: String) async throws -> String { "https://example.test/mcp/\(provider)" }
    func disconnect(provider: String) async throws {}
    func deleteAllData() async throws {}
    var goalCalls: [(raceId: String, goalSeconds: Int?)] = []
    var goalError: Error?
    func setRaceGoal(raceId: String, raceName: String, raceDate: String, goalSeconds: Int?) async throws {
        if let goalError { throw goalError }
        goalCalls.append((raceId, goalSeconds))
    }
    var categoryCalls: [[String]] = []
    func setCategories(_ ids: [String]) async throws { categoryCalls.append(ids) }
    /// What the server reports (a restored account that already holds data).
    var reviewerPassword: String?
    var reviewerCalls = 0
    func signInReviewer(email: String, password: String) async throws {
        reviewerCalls += 1
        guard password == reviewerPassword else { throw BackendError.notReviewer }
    }
    var serverStatus = ServerStatus.empty
    func status() async throws -> ServerStatus { serverStatus }
    func batchExists(batchId: String) async throws -> Bool { true }
    func signOut() async {}
    func upload(batchId: String, gz: Data, sha256: String, typeId: String) async throws {}
}

@MainActor
final class AppModelTests: XCTestCase {
    private func makeModel(_ backend: StubBackend) -> AppModel {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let defaults = UserDefaults(suiteName: "appmodel-\(UUID().uuidString)")!
        return AppModel(backend: backend, source: ScriptedSource(), outbox: Outbox(root: root), scope: .empty, telemetry: NoTelemetry(), defaults: defaults)
    }

    func testTheFinishTimeIsStoredAndSentUntilTheServerHasIt() async throws {
        let backend = StubBackend()
        let model = makeModel(backend)
        model.edition = SpecialEdition.chicago2026
        XCTAssertNil(model.goalSeconds)
        backend.goalError = URLError(.notConnectedToInternet)
        model.saveGoal(seconds: 16_200)
        XCTAssertEqual(model.goalSeconds, 16_200)
        await model.goalSend?.value
        XCTAssertTrue(backend.goalCalls.isEmpty, "offline: nothing sent, still pending")
        backend.goalError = nil
        await model.sendGoalIfPending()
        XCTAssertEqual(backend.goalCalls.map(\.raceId), ["chicago-marathon-2026"])
        XCTAssertEqual(backend.goalCalls.first?.goalSeconds, 16_200)
        await model.sendGoalIfPending()
        XCTAssertEqual(backend.goalCalls.count, 1, "sent once")
        model.saveGoal(seconds: 5)  // outside the accepted range
        XCTAssertEqual(model.goalSeconds, 16_200)
    }

    func testReviewSignInOpensHomeWithoutSyncingAppleHealth() async {
        let backend = StubBackend()
        backend.reviewerPassword = "right"
        let model = makeModel(backend)
        XCTAssertEqual(model.phase, .welcome)
        let wrong = await model.signInAsReviewer(email: "r@example.test", password: "wrong")
        XCTAssertFalse(wrong)
        XCTAssertEqual(model.phase, .welcome, "a failed sign-in stays on the welcome page")
        XCTAssertNotNil(model.errorMessage)
        model.errorMessage = nil
        let ok = await model.signInAsReviewer(email: " r@example.test ", password: "right")
        XCTAssertTrue(ok)
        XCTAssertEqual(model.phase, .home)
        XCTAssertTrue(model.isReviewDemo)
        XCTAssertTrue(model.appleAccountLinked, "review mode uses the public connector flow")
        await model.syncNow()
        XCTAssertEqual(backend.registerCalls, 0, "review mode never registers a device or reads Apple Health")
        await model.exitReviewDemo()
        XCTAssertEqual(model.phase, .welcome)
        XCTAssertFalse(model.isReviewDemo)
    }

    func testAnAccountSwitchStartsTheFirstSyncOverOnTheNewAccount() async throws {
        let backend = StubBackend()
        let box = Outbox(root: FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString))
        let model = AppModel(backend: backend, source: ScriptedSource(), outbox: box, scope: .empty, telemetry: NoTelemetry(), defaults: UserDefaults(suiteName: "switch-\(UUID().uuidString)")!)
        await model.syncNow()
        try box.update { $0.detailsDone = ["W1"] }
        let registered = backend.registerCalls
        // The old account was removed on the server; the app fell back to a new one. What the outbox says is uploaded went to the old account.
        backend.uid = "stub-user-2"
        await model.syncNow()
        XCTAssertGreaterThan(backend.registerCalls, registered, "the new account is registered")
        XCTAssertTrue(box.state.detailsDone.isEmpty, "everything is uploaded again to the new account")
        // The same account again leaves the outbox alone.
        try box.update { $0.detailsDone = ["W2"] }
        await model.syncNow()
        XCTAssertEqual(box.state.detailsDone, ["W2"])
    }

    func testOfflineSyncShowsAnIssueThatClearsOnSuccess() async {
        let backend = StubBackend()
        backend.signInError = URLError(.notConnectedToInternet)
        let model = makeModel(backend)
        XCTAssertNil(model.syncIssue)

        await model.syncNow()
        XCTAssertEqual(model.syncIssue?.contains("offline"), true)

        backend.signInError = nil
        await model.syncNow()
        XCTAssertNil(model.syncIssue)
    }

    func testAPullToRefreshRunsACheckAndWaitsForIt() async {
        let backend = StubBackend()
        let model = makeModel(backend)
        XCTAssertFalse(model.isChecking)
        await model.pullToRefresh()
        XCTAssertGreaterThan(backend.registerCalls, 0, "the pull started a sync")
        XCTAssertFalse(model.isChecking, "and it was over when the spinner went away")
        XCTAssertNil(model.syncIssue)
    }

    func testAFailedCheckStillEndsThePullToRefresh() async {
        let backend = StubBackend()
        backend.signInError = URLError(.notConnectedToInternet)
        let model = makeModel(backend)
        await model.pullToRefresh()
        XCTAssertFalse(model.isChecking)
        XCTAssertEqual(model.syncIssue?.contains("offline"), true)
    }

    func testChecksAreCountedWhileTheyRun() async {
        let backend = StubBackend()
        let model = makeModel(backend)
        await model.syncNow()
        XCTAssertEqual(model.checksRunning, 0)
        backend.signInError = BackendError.badResponse
        await model.syncNow()
        XCTAssertEqual(model.checksRunning, 0, "a failed check also ends")
    }

    func testOtherFailuresAskTheUserToRetry() async {
        let backend = StubBackend()
        backend.signInError = BackendError.badResponse
        let model = makeModel(backend)
        await model.syncNow()
        XCTAssertEqual(model.syncIssue?.contains("Pull down"), true)
    }

    func testAppleLinkOnWelcomeCanRestoreAnExistingAccount() async {
        let backend = StubBackend()
        let model = makeModel(backend)
        await model.linkAppleAccount(AppleSignInResult(idToken: "test", nonce: "nonce", authorizationCode: "code"))
        XCTAssertEqual(backend.appleRestoreChoices, [true])
        XCTAssertTrue(model.appleAccountLinked)
        XCTAssertEqual(model.phase, .welcome, "linking does not bypass Health permission onboarding")
        XCTAssertFalse(model.busy)
    }

    func testAppleLinkNeverRestoresOverAnOnboardedDataset() async {
        let backend = StubBackend()
        let model = makeModel(backend)
        model.phase = .home
        await model.linkAppleAccount(AppleSignInResult(idToken: "test", nonce: "nonce", authorizationCode: "code"))
        XCTAssertEqual(backend.appleRestoreChoices, [false])
        XCTAssertTrue(model.appleAccountLinked)
        XCTAssertEqual(model.phase, .home)
    }

    func testAppleAccountConflictKeepsTheCurrentIdentityAndShowsRecovery() async {
        let backend = StubBackend()
        backend.appleLinkError = AppleSignInError.accountConflict
        let model = makeModel(backend)
        await model.linkAppleAccount(AppleSignInResult(idToken: "test", nonce: "nonce", authorizationCode: "code"))
        XCTAssertFalse(model.appleAccountLinked)
        XCTAssertEqual(model.phase, .welcome)
        XCTAssertTrue(model.errorMessage?.contains("workouts have not changed") == true)
        XCTAssertFalse(model.busy)
    }

    func testAppleLinkCannotStartWhileAnotherActionIsBusy() async {
        let backend = StubBackend()
        let model = makeModel(backend)
        model.busy = true
        await model.linkAppleAccount(AppleSignInResult(idToken: "test", nonce: "nonce", authorizationCode: "code"))
        XCTAssertTrue(backend.appleRestoreChoices.isEmpty)
        XCTAssertTrue(model.busy)
    }

    func testSyncRecoversThePersistedAppleAccountState() async {
        let backend = StubBackend()
        backend.appleLinked = true
        let model = makeModel(backend)
        await model.syncNow()
        XCTAssertTrue(model.appleAccountLinked)
    }

    func testConnectFailureNamesTheStepAndCode() async {
        let backend = StubBackend()
        backend.registerError = NSError(domain: "com.firebase.functions", code: 13)
        let model = makeModel(backend)
        await model.connectHealth()
        XCTAssertEqual(model.phase, .welcome)
        XCTAssertEqual(model.errorMessage?.contains("register: com.firebase.functions 13"), true)
        XCTAssertEqual(model.errorMessage?.hasPrefix("Something went wrong. Please try again."), true)

        backend.registerError = nil
        backend.signInError = NSError(domain: "FIRAuthErrorDomain", code: 17999)
        await model.connectHealth()
        XCTAssertEqual(model.errorMessage?.contains("sign-in: FIRAuthErrorDomain 17999"), true)
    }

    func testCanConnectAgainAfterDeletingAllData() async {
        let model = makeModel(StubBackend())
        await model.connectHealth()
        XCTAssertEqual(model.phase, .account)
        await model.deleteAllData()
        XCTAssertEqual(model.phase, .welcome)
        XCTAssertFalse(model.busy, "the welcome button must not stay disabled after deletion")
        await model.connectHealth()
        XCTAssertEqual(model.phase, .account)
        XCTAssertFalse(model.busy)
    }

    /// The same objects the -uiTesting app uses (fake backend and HealthKit, the real coverage file).
    func testUITestingStackReconnectsAfterDelete() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let defaults = UserDefaults(suiteName: "appmodel-\(UUID().uuidString)")!
        defaults.set(true, forKey: "healthConnected")
        let scope = HealthTypes.scope(HealthTypes.loadCoverage())
        XCTAssertNotNil(scope.workout)
        let model = AppModel(backend: FakeBackend(), source: FakeHealthSource(), outbox: Outbox(root: root), scope: scope, telemetry: NoTelemetry(), defaults: defaults)
        XCTAssertEqual(model.phase, .home)
        model.start()
        try await Task.sleep(for: .milliseconds(300))
        await model.deleteAllData()
        XCTAssertEqual(model.phase, .welcome)
        XCTAssertFalse(model.busy)

        let done = expectation(description: "connect finishes")
        Task { @MainActor in
            await model.connectHealth()
            done.fulfill()
        }
        await fulfillment(of: [done], timeout: 15)
        XCTAssertEqual(model.phase, .account)
        XCTAssertFalse(model.busy)
    }

    func testSwitchingACategoryOnTellsTheServerFirstAndOffDeletesIt() async {
        let backend = StubBackend()
        let model = makeModel(backend)
        await model.setCategory("devices", on: true)
        XCTAssertTrue(model.isEnabled("devices"))
        XCTAssertEqual(backend.categoryCalls.last, ["core", "devices"])
        await model.setCategory("devices", on: false)
        XCTAssertFalse(model.isEnabled("devices"))
        XCTAssertEqual(backend.categoryCalls.last, ["core"])
        await model.setCategory("core", on: false)
        XCTAssertEqual(backend.categoryCalls.count, 2, "core is always on and never sent as a change")
    }

    func testDefaultCategoriesAreAppliedOnTheFirstSyncAndTheServerIsTold() async {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        var scope = SyncScope.empty
        scope.categories = [CoverageCategory(id: "core", label: "Core", default: true), CoverageCategory(id: "devices", label: "Devices", default: true), CoverageCategory(id: "cycle", label: "Cycle", default: nil)]
        let backend = StubBackend()
        let model = AppModel(backend: backend, source: ScriptedSource(), outbox: Outbox(root: root), scope: scope, telemetry: NoTelemetry(), defaults: UserDefaults(suiteName: "appmodel-\(UUID().uuidString)")!)
        XCTAssertTrue(model.isEnabled("devices"), "default groups are on from the start")
        XCTAssertFalse(model.isEnabled("cycle"), "groups without a default stay off")
        await model.syncNow()
        XCTAssertEqual(backend.categoryCalls.first, ["core", "devices"])
        let calls = backend.categoryCalls.count
        await model.syncNow()
        XCTAssertEqual(backend.categoryCalls.count, calls, "the defaults are applied once")
    }

    func testConnectGoesToTheAccountPageAndSyncStartsRightAway() async throws {
        let backend = StubBackend()
        let defaults = UserDefaults(suiteName: "appmodel-\(UUID().uuidString)")!
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let model = AppModel(backend: backend, source: ScriptedSource(), outbox: Outbox(root: root), scope: .empty, telemetry: NoTelemetry(), defaults: defaults)
        await model.connectHealth()
        XCTAssertEqual(model.phase, .account)
        XCTAssertEqual(model.connectStage, "")
        XCTAssertTrue(defaults.bool(forKey: AppModel.pendingAccountKey))
        XCTAssertEqual(defaults.string(forKey: AppModel.onboardingUidKey), "stub-user")
        try await Task.sleep(for: .milliseconds(300))
        XCTAssertGreaterThan(backend.categoryCalls.count, 0)
        // Reopening before signing in lands on the account page again.
        let reopened = AppModel(backend: backend, source: ScriptedSource(), outbox: Outbox(root: root), scope: .empty, telemetry: NoTelemetry(), defaults: defaults)
        XCTAssertEqual(reopened.phase, .account)
    }

    func testProductMilestonesAndSyncOutcomeAreReportedWithoutHealthValues() async throws {
        let backend = StubBackend()
        let model = makeModel(backend)
        await model.connectHealth()
        try await Task.sleep(for: .milliseconds(50))
        XCTAssertTrue(backend.productEvents.contains { $0.name == "health_connect_started" })
        XCTAssertTrue(backend.productEvents.contains { $0.name == "health_connected" })
        await model.linkAppleAccount(AppleSignInResult(idToken: "t", nonce: "n", authorizationCode: "c"))
        try await Task.sleep(for: .milliseconds(50))
        XCTAssertTrue(backend.productEvents.contains { $0.name == "apple_linked" })
        await model.syncNow()
        try await Task.sleep(for: .milliseconds(50))
        let sync = backend.productEvents.last { $0.name == "sync_finished" }
        XCTAssertEqual(sync?.outcome, "success")
        XCTAssertNotNil(sync?.durationMs)
    }

    func testProductEventsThatCannotBeSentAreQueuedAndSentLater() async throws {
        let backend = StubBackend()
        backend.productEventError = URLError(.notConnectedToInternet)
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let defaults = UserDefaults(suiteName: "appmodel-\(UUID().uuidString)")!
        let model = AppModel(backend: backend, source: ScriptedSource(), outbox: Outbox(root: root), scope: .empty, telemetry: NoTelemetry(), defaults: defaults)
        await model.connectHealth()
        try await Task.sleep(for: .milliseconds(100))
        XCTAssertTrue(backend.productEvents.isEmpty)
        XCTAssertTrue(ProductEventQueue(defaults: defaults).load().contains { $0.name == "health_connect_started" }, "kept on the phone while offline")
        backend.productEventError = nil
        await model.syncNow()
        try await Task.sleep(for: .milliseconds(200))
        let names = backend.productEvents.map(\.name)
        XCTAssertEqual(names.first, "health_connect_started", "queued events are sent first, in order")
        XCTAssertTrue(names.contains("sync_finished"))
        XCTAssertTrue(ProductEventQueue(defaults: defaults).load().isEmpty)
    }

    func testSigningInOnTheAccountPageFinishesOnboarding() async {
        let backend = StubBackend()
        let defaults = UserDefaults(suiteName: "appmodel-\(UUID().uuidString)")!
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let model = AppModel(backend: backend, source: ScriptedSource(), outbox: Outbox(root: root), scope: .empty, telemetry: NoTelemetry(), defaults: defaults)
        await model.connectHealth()
        await model.linkAppleAccount(AppleSignInResult(idToken: "t", nonce: "n", authorizationCode: "c"))
        XCTAssertEqual(model.phase, .home)
        XCTAssertTrue(model.appleAccountLinked)
        XCTAssertEqual(backend.freshAccountChoices, ["stub-user"], "only the account created by this onboarding may be replaced")
        XCTAssertFalse(defaults.bool(forKey: AppModel.pendingAccountKey))
        XCTAssertNil(defaults.string(forKey: AppModel.onboardingUidKey))
        let reopened = AppModel(backend: backend, source: ScriptedSource(), outbox: Outbox(root: root), scope: .empty, telemetry: NoTelemetry(), defaults: defaults)
        XCTAssertEqual(reopened.phase, .home)
    }

    func testAccountPageFailureStaysOnTheAccountPage() async {
        let backend = StubBackend()
        let model = makeModel(backend)
        await model.connectHealth()
        backend.appleLinkError = AppleSignInError.accountConflict
        await model.linkAppleAccount(AppleSignInResult(idToken: "t", nonce: "n", authorizationCode: "c"))
        XCTAssertEqual(model.phase, .account, "sign-in is required")
        XCTAssertNotNil(model.errorMessage)
    }

    func testSignInFailureShowsTheErrorCodeButAConflictDoesNot() async {
        let backend = StubBackend()
        let model = makeModel(backend)
        await model.connectHealth()
        backend.appleLinkError = NSError(domain: "FIRAuthErrorDomain", code: 17015)
        await model.linkAppleAccount(AppleSignInResult(idToken: "t", nonce: "n", authorizationCode: "c"))
        XCTAssertTrue(model.errorMessage?.contains("(sign-in: FIRAuthErrorDomain 17015)") == true)
        model.errorMessage = nil
        backend.appleLinkError = AppleSignInError.accountConflict
        await model.linkAppleAccount(AppleSignInResult(idToken: "t", nonce: "n", authorizationCode: "c"))
        XCTAssertFalse(model.errorMessage?.contains("(sign-in:") == true)
    }

    func testSigningBackInToTheSameAccountResumesItsSyncProgress() async throws {
        let backend = StubBackend()
        backend.uid = "owner"
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let outbox = Outbox(root: root)
        let defaults = UserDefaults(suiteName: "appmodel-\(UUID().uuidString)")!
        let model = AppModel(backend: backend, source: ScriptedSource(), outbox: outbox, scope: .empty, telemetry: NoTelemetry(), defaults: defaults)
        await model.connectHealth()
        await model.linkAppleAccount(AppleSignInResult(idToken: "t", nonce: "n", authorizationCode: "c"))
        XCTAssertEqual(model.phase, .home)
        try outbox.update { $0.caughtUp.insert("kept-marker") }

        await model.logOut()
        XCTAssertEqual(model.phase, .welcome)
        XCTAssertFalse(outbox.state.caughtUp.contains("kept-marker"), "logging out empties this phone's progress")

        // Onboarding again on a new throwaway account, then signing in restores "owner", which holds data.
        backend.uid = "throwaway"
        backend.restoredUid = "owner"
        backend.serverStatus = ServerStatus(registered: true, deleting: false, setUp: [:], lastVisibleAt: 1, historySyncedBackTo: 1, typesWithData: 3)
        await model.connectHealth()
        await model.linkAppleAccount(AppleSignInResult(idToken: "t", nonce: "n", authorizationCode: "c"))
        XCTAssertEqual(model.phase, .home)
        XCTAssertTrue(outbox.state.caughtUp.contains("kept-marker"), "the account's progress is back, so only new data syncs")
    }

    func testProgressIsNotResumedWhenTheServerHoldsNoData() async throws {
        let backend = StubBackend()
        backend.uid = "owner"
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let outbox = Outbox(root: root)
        let defaults = UserDefaults(suiteName: "appmodel-\(UUID().uuidString)")!
        let model = AppModel(backend: backend, source: ScriptedSource(), outbox: outbox, scope: .empty, telemetry: NoTelemetry(), defaults: defaults)
        await model.connectHealth()
        await model.linkAppleAccount(AppleSignInResult(idToken: "t", nonce: "n", authorizationCode: "c"))
        try outbox.update { $0.caughtUp.insert("kept-marker") }
        await model.logOut()
        backend.uid = "throwaway"
        backend.restoredUid = "owner"
        await model.connectHealth()
        await model.linkAppleAccount(AppleSignInResult(idToken: "t", nonce: "n", authorizationCode: "c"))
        XCTAssertFalse(outbox.state.caughtUp.contains("kept-marker"), "an account with no data on the server is synced from scratch")
    }

    func testSavedProgressIsKeptPerAccountAndOnlyWhenNothingIsWaiting() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let outbox = Outbox(root: root)
        XCTAssertFalse(outbox.saveProgress(account: "a"), "nothing synced yet, nothing to keep")
        try outbox.update { $0.caughtUp.insert("w") }
        XCTAssertTrue(outbox.saveProgress(account: "a"))
        outbox.reset()
        XCTAssertFalse(outbox.restoreProgress(account: "b"), "another account has no saved progress")
        XCTAssertTrue(outbox.restoreProgress(account: "a"))
        XCTAssertEqual(outbox.state.caughtUp, ["w"])
        outbox.deleteSavedProgress()
        outbox.reset()
        XCTAssertFalse(outbox.restoreProgress(account: "a"))
    }

    func testRestoringAnExistingAccountStartsTheSyncOverAndFinishesOnboarding() async {
        let backend = StubBackend()
        backend.restoredUid = "restored-user"
        let model = makeModel(backend)
        await model.connectHealth()
        let callsBefore = backend.categoryCalls.count
        await model.linkAppleAccount(AppleSignInResult(idToken: "t", nonce: "n", authorizationCode: "c"))
        XCTAssertEqual(model.phase, .home)
        XCTAssertGreaterThan(backend.categoryCalls.count, callsBefore, "the restored account is told which data groups are on")
        XCTAssertFalse(model.busy)
    }

    func testSigningInDoesNotWaitForARunningSyncToStop() async throws {
        let source = StubbornSource()
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let model = AppModel(backend: StubBackend(), source: source, outbox: Outbox(root: root), scope: .empty, telemetry: NoTelemetry(), defaults: UserDefaults(suiteName: "appmodel-\(UUID().uuidString)")!)
        await model.connectHealth()
        try await Task.sleep(for: .milliseconds(400))
        XCTAssertTrue(source.reading, "the sync is busy reading Health, and ignores cancellation for a few seconds")
        let started = Date()
        await model.linkAppleAccount(AppleSignInResult(idToken: "t", nonce: "n", authorizationCode: "c"))
        XCTAssertLessThan(Date().timeIntervalSince(started), 2.0, "sign-in must not wait for the sync")
        XCTAssertEqual(model.phase, .home)
        XCTAssertFalse(model.busy)
    }

    func testRemovedGroupsAreNotOfferedAndAreDroppedFromASavedChoice() {
        let scope = HealthTypes.scope(HealthTypes.loadCoverage())
        let ids = Set(scope.categories.map(\.id))
        for removed in ["devices", "heart", "mind", "medications"] { XCTAssertFalse(ids.contains(removed), "\(removed) was removed from the app") }
        XCTAssertEqual(scope.categories.first { $0.id == "cycle" }?.default, true, "other groups keep their defaults")
        let defaults = UserDefaults(suiteName: "appmodel-\(UUID().uuidString)")!
        defaults.set(["core", "cycle", "devices", "mind", "medications"], forKey: ConsentStore.key)
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let model = AppModel(backend: StubBackend(), source: ScriptedSource(), outbox: Outbox(root: root), scope: scope, telemetry: NoTelemetry(), defaults: defaults)
        XCTAssertTrue(model.isEnabled("cycle"))
        XCTAssertFalse(model.isEnabled("devices"))
        XCTAssertFalse(model.isEnabled("mind"))
        XCTAssertFalse(model.isEnabled("medications"))
    }

    func testErrorMessagesAreActionable() {
        XCTAssertTrue(AppModel.message(for: URLError(.notConnectedToInternet)).contains("offline"))
        XCTAssertTrue(AppModel.message(for: NSError(domain: "com.firebase.functions", code: 8)).contains("Too many"))
        XCTAssertEqual(AppModel.message(for: NSError(domain: "com.firebase.functions", code: 9, userInfo: [NSLocalizedDescriptionKey: "This account is being deleted."])), "This account is being deleted.")
        XCTAssertEqual(AppModel.message(for: BackendError.notSignedIn), "Could not sign in. Check your internet connection.")
        XCTAssertEqual(AppModel.message(for: NSError(domain: "x", code: 1)), "Something went wrong. Please try again.")
    }
}

/// Health source whose permission request fails or never answers (as seen on a real iPhone).
final class AuthProblemSource: HealthSource, @unchecked Sendable {
    var authError: Error?
    var hang = false
    var isAvailable: Bool { true }
    func requestAuthorization(scope: SyncScope) async throws {
        if hang { try await Task.sleep(for: .seconds(3600)) }
        if let authError { throw authError }
    }
    func workouts(from: Date, to: Date) async throws -> [Record] { [] }
    func anchoredPage(_ type: SyncType, anchor: Data?, limit: Int) async throws -> AnchoredPage {
        AnchoredPage(records: [], newAnchor: nil, objectCount: 0)
    }
    func workoutIndex() async throws -> [WorkoutRef] { [] }
    func workoutDetail(id: String, gen: Int64) async throws -> [Record]? { nil }
    func dailyContext(from: Date, to: Date) async throws -> [Record] { [] }
    func earliestDailyDate() async throws -> Date? { nil }
    func observeWorkouts(onChange: @escaping @Sendable (@escaping @Sendable () -> Void) -> Void) {}
}

@MainActor
final class ConnectPermissionTests: XCTestCase {
    private func makeModel(_ source: AuthProblemSource) -> AppModel {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let defaults = UserDefaults(suiteName: "connect-\(UUID().uuidString)")!
        return AppModel(backend: StubBackend(), source: source, outbox: Outbox(root: root), scope: .empty, telemetry: NoTelemetry(), defaults: defaults)
    }

    func testHealthKitSourceLookupErrorTellsTheUserToRestart() async {
        let source = AuthProblemSource()
        source.authError = NSError(domain: "com.apple.healthkit", code: 3,
                                   userInfo: [NSLocalizedDescriptionKey: "Failed to look up source with bundle identifier \"app.test\""])
        let model = makeModel(source)
        await model.connectHealth()
        XCTAssertEqual(model.phase, .welcome)
        XCTAssertEqual(model.errorMessage?.contains("Restart your iPhone"), true)
        XCTAssertEqual(model.errorMessage?.contains("health-permission: com.apple.healthkit 3"), true)
        XCTAssertEqual(model.errorMessage?.contains("Failed to look up source"), true)
        XCTAssertFalse(model.busy)
    }

    func testSilentPermissionRequestShowsWhatToDo() async throws {
        let source = AuthProblemSource()
        source.hang = true
        let model = makeModel(source)
        model.permissionHintDelay = .milliseconds(100)
        let connecting = Task { await model.connectHealth() }
        try await Task.sleep(for: .milliseconds(50))
        XCTAssertEqual(model.connectStage, "", "progress is silent; only a stall is shown")
        try await Task.sleep(for: .milliseconds(400))
        XCTAssertEqual(model.connectStage, AppModel.permissionStallHint)
        XCTAssertTrue(model.busy)
        connecting.cancel()
    }

    func testButtonsSessionLengthAndSyncTriggerAreQueuedWithFixedNamesOnly() async throws {
        let backend = StubBackend()
        backend.productEventError = URLError(.notConnectedToInternet)
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let defaults = UserDefaults(suiteName: "appmodel-\(UUID().uuidString)")!
        let model = AppModel(backend: backend, source: ScriptedSource(), outbox: Outbox(root: root), scope: .empty, telemetry: NoTelemetry(), defaults: defaults)
        model.reportAction("help")
        model.recordAIConsent(.claude)
        model.start()
        model.appBackgrounded()
        await model.syncNow(trigger: "pull")
        try await Task.sleep(for: .milliseconds(100))
        let queued = ProductEventQueue(defaults: defaults).load()
        let actions = queued.filter { $0.name == "action_tapped" }.compactMap { $0.extra?["action"] }
        XCTAssertEqual(actions, ["help", "setup_allow_claude", "started_claude"])
        XCTAssertEqual(queued.first { $0.name == "app_backgrounded" }?.extra, ["length": "under_10s"])
        XCTAssertTrue(queued.contains { $0.name == "sync_finished" && $0.extra?["trigger"] == "pull" })
    }

    /// The end of the connecting funnel: "connected_<id>" once per connection the app sees, never for connections that
    /// were already on when the app was updated, and again after a disconnect and a new connection.
    func testConnectedIsCountedOncePerConnection() async throws {
        let backend = StubBackend()
        backend.productEventError = URLError(.notConnectedToInternet)
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let defaults = UserDefaults(suiteName: "appmodel-\(UUID().uuidString)")!
        let model = AppModel(backend: backend, source: ScriptedSource(), outbox: Outbox(root: root), scope: .empty, telemetry: NoTelemetry(), defaults: defaults)
        func connected() -> [String] {
            ProductEventQueue(defaults: defaults).load().filter { $0.name == "action_tapped" }.compactMap { $0.extra?["action"] }.filter { $0.hasPrefix("connected_") }
        }
        var status = ServerStatus.empty
        status.registered = true
        status.setUp = ["chatgpt": true]
        backend.serverStatus = status
        await model.refreshStatus()
        XCTAssertEqual(connected(), [], "already on when the app was updated: not counted")

        status.setUp = ["chatgpt": true, "claude": true]
        status.intervals = IntervalsStatus(offered: true, connected: true, status: "ok", errorCode: nil, lastSyncAt: nil, planned: 0)
        backend.serverStatus = status
        await model.refreshStatus()
        await model.refreshStatus()
        XCTAssertEqual(connected(), ["connected_claude", "connected_intervals"], "new connections, counted once")

        status.setUp = ["chatgpt": true]
        backend.serverStatus = status
        await model.refreshStatus()
        status.setUp = ["chatgpt": true, "claude": true]
        backend.serverStatus = status
        await model.refreshStatus()
        XCTAssertEqual(connected(), ["connected_claude", "connected_intervals", "connected_claude"], "connected again after a disconnect")

        // A disconnect and a new connection inside one sheet, with no refresh between them, count too.
        model.status.intervals = .notConnected
        model.status.intervals = IntervalsStatus(offered: true, connected: true, status: "ok", errorCode: nil, lastSyncAt: nil, planned: 0)
        XCTAssertEqual(connected().last, "connected_intervals")
        XCTAssertEqual(connected().count, 4)

        // Sending to Intervals.icu counts only once the person allowed it (one sign-in, two rows).
        model.status.intervals?.canSend = true
        XCTAssertEqual(connected().last, "connected_intervals_out")
        XCTAssertEqual(connected().count, 5)
    }

    /// Copying keeps the prompt on screen, through refreshes too; it moves back only when Home picks again (a new day or a
    /// new workout).
    func testCopiedQuestionStaysUntilHomePicksAgain() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let model = AppModel(backend: StubBackend(), source: ScriptedSource(), outbox: Outbox(root: root), scope: .empty, telemetry: NoTelemetry(),
                             defaults: UserDefaults(suiteName: "appmodel-\(UUID().uuidString)")!)
        model.askWorkoutsReader = { (kinds: [.run, .ride, .swim], last: nil) }
        await model.refreshAskWorkouts()
        XCTAssertGreaterThan(model.askQuestions().count, 2)
        let first = model.askQuestions()[0]
        model.copyQuestion(first)
        XCTAssertEqual(model.askQuestions()[0].id, first.id, "no jump right after the tap")
        await model.refreshAskWorkouts()
        XCTAssertEqual(model.askQuestions()[0].id, first.id, "a refresh on the same day with no new workout keeps it")
        let tomorrow = Date().addingTimeInterval(86_400)
        await model.refreshAskWorkouts(now: tomorrow)
        XCTAssertNotEqual(model.askQuestions(now: tomorrow)[0].id, first.id, "moved back on a new day")
    }

    func testConnectionsBeforeTheFirstRefreshAreNotCounted() async throws {
        let backend = StubBackend()
        backend.productEventError = URLError(.notConnectedToInternet)
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let defaults = UserDefaults(suiteName: "appmodel-\(UUID().uuidString)")!
        let model = AppModel(backend: backend, source: ScriptedSource(), outbox: Outbox(root: root), scope: .empty, telemetry: NoTelemetry(), defaults: defaults)
        model.status.setUp = ["claude": true]
        var status = ServerStatus.empty
        status.registered = true
        status.setUp = ["claude": true]
        backend.serverStatus = status
        await model.refreshStatus()
        let actions = ProductEventQueue(defaults: defaults).load().compactMap { $0.extra?["action"] }
        XCTAssertFalse(actions.contains("connected_claude"), "only a server refresh does the first remembering")
    }

    func testSessionLengthBuckets() {
        XCTAssertEqual(AppModel.sessionLengthBucket(seconds: 3), "under_10s")
        XCTAssertEqual(AppModel.sessionLengthBucket(seconds: 10), "10s_1m")
        XCTAssertEqual(AppModel.sessionLengthBucket(seconds: 120), "1m_5m")
        XCTAssertEqual(AppModel.sessionLengthBucket(seconds: 3_600), "5m_plus")
    }
}

/// Source whose reads ignore cancellation for a few seconds (a sync that is slow to stop).
final class StubbornSource: HealthSource, @unchecked Sendable {
    private let lock = NSLock()
    private var _reading = false
    var reading: Bool { lock.withLock { _reading } }
    var isAvailable: Bool { true }
    func requestAuthorization(scope: SyncScope) async throws {}
    private func block() {
        lock.withLock { _reading = true }
        let end = Date().addingTimeInterval(4)
        while Date() < end { Thread.sleep(forTimeInterval: 0.05) }
    }
    func workouts(from: Date, to: Date) async throws -> [Record] { block(); return [] }
    func anchoredPage(_ type: SyncType, anchor: Data?, limit: Int) async throws -> AnchoredPage {
        block()
        return AnchoredPage(records: [], newAnchor: nil, objectCount: 0)
    }
    func workoutIndex() async throws -> [WorkoutRef] { block(); return [] }
    func workoutDetail(id: String, gen: Int64) async throws -> [Record]? { nil }
    func dailyContext(from: Date, to: Date) async throws -> [Record] { block(); return [] }
    func earliestDailyDate() async throws -> Date? { nil }
    func observeWorkouts(onChange: @escaping @Sendable (@escaping @Sendable () -> Void) -> Void) {}
}
