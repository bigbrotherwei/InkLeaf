// Check a real app bundle's update using Sparkle's public API. The probe only
// checks availability; it never asks Sparkle to terminate or replace a running app.
#import <AppKit/AppKit.h>
#import <Sparkle/Sparkle.h>

@interface Discovery : NSObject <SPUUpdaterDelegate>
@property(copy) NSString *feed;
@property(copy) NSString *expectedBuild;
@property(copy) NSString *expectedArchive;
@property BOOL found;
@property BOOL install;
@end

@implementation Discovery
- (BOOL)updaterShouldRelaunchApplication:(SPUUpdater *)updater { return NO; }
- (NSString *)feedURLStringForUpdater:(SPUUpdater *)updater { return self.feed; }
- (void)updater:(SPUUpdater *)updater didFindValidUpdate:(SUAppcastItem *)item {
    self.found = [item.versionString isEqual:self.expectedBuild] &&
        [item.fileURL.absoluteString isEqual:self.expectedArchive];
}
- (void)updater:(SPUUpdater *)updater didFinishUpdateCycleForUpdateCheck:(SPUUpdateCheck)check error:(NSError *)error {
    if (self.install && self.found && !error) return;
    if (self.found && !error) {
        puts("Sparkle discovered the expected build and permanent archive URL.");
        exit(0);
    }
    fprintf(stderr, "Sparkle did not select the expected update: %s\n", error.description.UTF8String ?: "no matching item");
    exit(1);
}
@end

// Exercise Sparkle's own downloader, extractor and installer against two
// disposable app copies that have a unique bundle ID and no running instances.
@interface InstallationDriver : NSObject <SPUUserDriver>
@end
@implementation InstallationDriver
- (void)showUpdatePermissionRequest:(SPUUpdatePermissionRequest *)r reply:(void (^)(SUUpdatePermissionResponse *))reply {
    reply([[SUUpdatePermissionResponse alloc] initWithAutomaticUpdateChecks:NO sendSystemProfile:NO]);
}
- (void)showUserInitiatedUpdateCheckWithCancellation:(void (^)(void))cancel {}
- (void)showUpdateFoundWithAppcastItem:(SUAppcastItem *)item state:(SPUUserUpdateState *)state reply:(void (^)(SPUUserUpdateChoice))reply {
    reply(SPUUserUpdateChoiceInstall);
}
- (void)showUpdateReleaseNotesWithDownloadData:(SPUDownloadData *)data {}
- (void)showUpdateReleaseNotesFailedToDownloadWithError:(NSError *)error {}
- (void)showUpdateNotFoundWithError:(NSError *)error acknowledgement:(void (^)(void))done {
    fprintf(stderr,"Update not found: %s\n", error.description.UTF8String); exit(1);
}
- (void)showUpdaterError:(NSError *)error acknowledgement:(void (^)(void))done {
    fprintf(stderr,"Update failed: %s\n", error.description.UTF8String); exit(1);
}
- (void)showDownloadInitiatedWithCancellation:(void (^)(void))cancel {}
- (void)showDownloadDidReceiveExpectedContentLength:(uint64_t)length {}
- (void)showDownloadDidReceiveDataOfLength:(uint64_t)length {}
- (void)showDownloadDidStartExtractingUpdate { puts("Sparkle is extracting the downloaded archive."); }
- (void)showExtractionReceivedProgress:(double)progress {}
- (void)showReadyToInstallAndRelaunch:(void (^)(SPUUserUpdateChoice))reply { reply(SPUUserUpdateChoiceInstall); }
- (void)showInstallingUpdateWithApplicationTerminated:(BOOL)quit retryTerminatingApplication:(void (^)(void))retry {}
- (void)showUpdateInstalledAndRelaunched:(BOOL)relaunched acknowledgement:(void (^)(void))done {
    done(); puts("Sparkle installed the update."); exit(0);
}
- (void)dismissUpdateInstallation {}
- (void)showUpdateInFocus {}
@end

int main(int argc, const char **argv) {
    @autoreleasepool {
        setbuf(stdout, NULL);
        BOOL install = argc == 6 && strcmp(argv[5], "--install") == 0;
        if (argc != 5 && !install) return 2;
        [NSApplication sharedApplication];
        [NSApp setActivationPolicy:NSApplicationActivationPolicyProhibited];
        NSBundle *host = [NSBundle bundleWithPath:@(argv[1])];
        if (install && ![host.bundleIdentifier hasPrefix:@"local.inkleaf.update-fixture."]) {
            fprintf(stderr, "Refusing to install outside an isolated test bundle.\n"); return 2;
        }
        Discovery *delegate = [Discovery new];
        delegate.install = install;
        delegate.feed = @(argv[2]);
        delegate.expectedBuild = @(argv[3]);
        delegate.expectedArchive = @(argv[4]);
        id<SPUUserDriver> driver = install ? (id<SPUUserDriver>)[InstallationDriver new] :
            [[SPUStandardUserDriver alloc] initWithHostBundle:host delegate:nil];
        SPUUpdater *updater = [[SPUUpdater alloc] initWithHostBundle:host applicationBundle:host
            userDriver:driver delegate:delegate];
        NSError *error = nil;
        if (![updater startUpdater:&error]) {
            fprintf(stderr, "Sparkle failed to start: %s\n", error.description.UTF8String);
            return 1;
        }
        if (install) [updater checkForUpdates]; else [updater checkForUpdateInformation];
        [NSRunLoop.mainRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:45]];
        (void)updater;
        (void)delegate;
        fprintf(stderr, "Sparkle timed out waiting for the local feed.\n");
        return 1;
    }
}
