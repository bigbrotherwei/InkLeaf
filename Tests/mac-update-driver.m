// Linked only into the disposable CI fixture. Sparkle still owns downloading,
// verifying, installing, terminating and relaunching the real InkLeaf executable.
#import <AppKit/AppKit.h>
#import <Sparkle/Sparkle.h>
#import <WebKit/WebKit.h>
#import <objc/runtime.h>

static NSString *directory(void) { return [NSBundle.mainBundle objectForInfoDictionaryKey:@"InkLeafSessionTest"]; }
static NSURL *file(NSString *name) { return [NSURL fileURLWithPath:[directory() stringByAppendingPathComponent:name]]; }
static void record(NSString *name, NSString *value) {
    [value writeToURL:file(name) atomically:YES encoding:NSUTF8StringEncoding error:nil];
}
static void trace(NSString *line) {
    NSString *previous = [NSString stringWithContentsOfURL:file(@"trace") encoding:NSUTF8StringEncoding error:nil] ?: @"";
    record(@"trace", [previous stringByAppendingFormat:@"%@\n", line]);
}
static void after(double seconds, void (^block)(void)) {
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(seconds * NSEC_PER_SEC)), dispatch_get_main_queue(), block);
}
static void fail(NSString *reason) { trace(reason); record(@"result", reason); exit(1); }

static void found(id self, SEL cmd, SUAppcastItem *item, SPUUserUpdateState *state, void (^reply)(SPUUserUpdateChoice)) {
    trace(@"Sparkle offered the update"); reply(SPUUserUpdateChoiceInstall);
}
static void ready(id self, SEL cmd, void (^reply)(SPUUserUpdateChoice)) {
    trace(@"Sparkle is ready to install and relaunch"); reply(SPUUserUpdateChoiceInstall);
}
static void (^retryTermination)(void);
static void installing(id self, SEL cmd, BOOL terminated, void (^retry)(void)) {
    retryTermination = [retry copy];
}
static void retryInstallation(void) {
    if (!retryTermination) { after(.2, ^{ retryInstallation(); }); return; }
    retryTermination();
}
static void driverError(id self, SEL cmd, NSError *error, void (^ack)(void)) { fail(error.description); }

static NSButton *sheetButton(NSView *view, NSArray<NSString *> *titles, NSString *key) {
    if ([view isKindOfClass:NSButton.class]) {
        NSButton *button = (NSButton *)view;
        if (button.enabled && ([titles containsObject:button.title] || [button.keyEquivalent isEqual:key])) return button;
    }
    for (NSView *child in view.subviews) {
        NSButton *found = sheetButton(child, titles, key);
        if (found) return found;
    }
    return nil;
}

static void watchSaveReview(BOOL retry) {
    for (NSWindow *w in NSApp.windows) {
        NSWindow *sheet = w.attachedSheet;
        NSButton *b = sheetButton(sheet.contentView, retry ? @[@"Save", @"保存", @"存储"] : @[@"Cancel", @"取消"],
                                  retry ? @"\r" : @"\033");
        if (!b) continue;
        trace([@"Click sheet button: " stringByAppendingString:b.title]);
        [b performClick:nil];
        if (!retry) {
            trace(@"Canceled update quit at the save sheet");
            after(.5, ^{
                NSArray *open = NSDocumentController.sharedDocumentController.documents;
                if (open.count != 5) fail([@"Documents after Cancel: " stringByAppendingString:[[open valueForKeyPath:@"fileURL.lastPathComponent"] description]]);
                if ([NSUserDefaults.standardUserDefaults objectForKey:@"update.reopenDocuments.v1"]) fail(@"Cancel persisted a session");
                record(@"cancelled", @"yes");
                retryInstallation();
                watchSaveReview(YES);
            });
        } else {
            trace(@"Saved the edited file and allowed the updater to quit");
        }
        return;
    }
    after(.12, ^{ watchSaveReview(retry); });
}

static WKWebView *frontEditor(NSView *root) {
    if ([root isKindOfClass:WKWebView.class] && !root.accessibilityHidden) return (WKWebView *)root;
    for (NSView *child in root.subviews) {
        WKWebView *found = frontEditor(child); if (found) return found;
    }
    return nil;
}
static void editThenUpdate(NSDocument *active, NSDocument *other) {
    WKWebView *web = frontEditor(active.windowControllers.firstObject.window.contentView);
    if (!web) { after(.1, ^{ editThenUpdate(active, other); }); return; }
    NSString *script = @"(() => {if (!window.ink?.ready) return false; const el=editor.vditor.wysiwyg.element;"
        "const t=el.querySelector('p')?.firstChild; if(!t || !t.textContent.includes('梅 雨.md')) return false;"
        "el.focus(); getSelection().collapse(t,t.length); return document.execCommand('insertText',false,' relaunch edit');})()";
    [web evaluateJavaScript:script completionHandler:^(id didEdit, NSError *error) {
        if (![didEdit boolValue]) { after(.15, ^{ editThenUpdate(active, other); }); return; }
        [other showWindows];
        trace(@"Four files and an empty draft arranged, one file edited");
        NSMenu *menu = [NSApp.mainMenu itemAtIndex:0].submenu;
        NSMenuItem *update = [menu itemWithTitle:@"检查更新"];
        if (!update || ![NSApp sendAction:update.action to:update.target from:update]) fail(@"No update menu action");
        watchSaveReview(NO);
    }];
}

static void openDocuments(NSUInteger index) {
    NSArray *names = @[@"Atlas.md", @"梅 雨.md", @"Plan.md", @"Missing.md"];
    NSDocumentController *dc = NSDocumentController.sharedDocumentController;
    if (index == names.count) {
        NSDocument *separate = [dc documentForURL:file(@"Plan.md")];
        NSWindowController *third = [separate.windowControllers firstObject];
        SEL detach = NSSelectorFromString(@"detachTab:");
        [NSApp sendAction:detach to:third from:nil];
        NSDocument *active = [dc documentForURL:file(@"梅 雨.md")];
        [active showWindows];
        editThenUpdate(active, separate);
        return;
    }
    NSURL *url = file(names[index]);
    [names[index] writeToURL:url atomically:YES encoding:NSUTF8StringEncoding error:nil];
    [dc openDocumentWithContentsOfURL:url display:YES completionHandler:^(NSDocument *d, BOOL exists, NSError *error) {
        if (!d || error) fail(error.description ?: @"Document did not open");
        openDocuments(index + 1);
    }];
}

static void start(void) {
    NSString *build = [NSBundle.mainBundle objectForInfoDictionaryKey:@"CFBundleVersion"];
    trace([@"Launched build " stringByAppendingString:build]);
    if ([build isEqual:@"101"]) {
        for (NSDocument *doc in NSDocumentController.sharedDocumentController.documents.copy) [doc close];
        NSError *error = nil;
        if (![NSDocumentController.sharedDocumentController openUntitledDocumentAndDisplay:YES error:&error]) fail(error.description);
        openDocuments(0);
    } else if ([NSFileManager.defaultManager fileExistsAtPath:file(@"ordinary").path]) {
        after(2, ^{
            for (NSDocument *d in NSDocumentController.sharedDocumentController.documents) {
                if (d.fileURL) fail(@"An ordinary launch repeated the update session");
            }
            record(@"ordinary-result", @"PASS");
            [NSApp terminate:nil];
        });
    } else {
        record(@"relaunched-pid", [@(NSProcessInfo.processInfo.processIdentifier) stringValue]);
        // ApplicationDidFinishLaunching schedules the one-shot restore asynchronously.
        void (^check)(void) = ^{
            NSDocumentController *dc = NSDocumentController.sharedDocumentController;
            NSMutableSet *names = [NSMutableSet set], *visible = [NSMutableSet set];
            for (NSDocument *d in dc.documents) {
                [names addObject:d.fileURL.lastPathComponent ?: @"untitled"];
                if (d.windowControllers.firstObject.window.isVisible) [visible addObject:d.fileURL.lastPathComponent ?: @"untitled"];
            }
            if (![names isEqual:[NSSet setWithArray:@[@"Atlas.md", @"梅 雨.md", @"Plan.md"]]]) fail([@"Wrong restored tabs: " stringByAppendingString:names.description]);
            if (![visible isEqual:[NSSet setWithArray:@[@"梅 雨.md", @"Plan.md"]]]) fail([@"Wrong selected tabs/windows: " stringByAppendingString:visible.description]);
            NSString *edited = [NSString stringWithContentsOfURL:file(@"梅 雨.md") encoding:NSUTF8StringEncoding error:nil];
            if (![edited containsString:@"relaunch edit"]) fail(@"Newly saved content missing from disk");
            if ([NSUserDefaults.standardUserDefaults objectForKey:@"update.reopenDocuments.v1"]) fail(@"Session was not consumed");
            trace(@"Restored the surviving tabs, both window groups and their selection");
            record(@"result", @"PASS");
            [NSApp terminate:nil];
        };
        after(5,check);
    }
}

@interface InkLeafSessionDriver : NSObject @end
@implementation InkLeafSessionDriver
+ (void)load {
    if (![NSBundle.mainBundle.bundleIdentifier hasPrefix:@"local.inkleaf.update-fixture."] || !directory()) return;
    Class driver = SPUStandardUserDriver.class;
    method_setImplementation(class_getInstanceMethod(driver, @selector(showUpdateFoundWithAppcastItem:state:reply:)), (IMP)found);
    method_setImplementation(class_getInstanceMethod(driver, @selector(showReadyToInstallAndRelaunch:)), (IMP)ready);
    method_setImplementation(class_getInstanceMethod(driver, @selector(showUpdaterError:acknowledgement:)), (IMP)driverError);
    method_setImplementation(class_getInstanceMethod(driver, @selector(showInstallingUpdateWithApplicationTerminated:retryTerminatingApplication:)), (IMP)installing);
    [NSNotificationCenter.defaultCenter addObserverForName:NSApplicationDidFinishLaunchingNotification object:nil
        queue:NSOperationQueue.mainQueue usingBlock:^(NSNotification *n) { after(.6, ^{ start(); }); }];
    [NSNotificationCenter.defaultCenter addObserverForName:NSApplicationWillTerminateNotification object:nil
        queue:NSOperationQueue.mainQueue usingBlock:^(NSNotification *n) {
            trace(@"Terminating fixture process");
            if ([[NSBundle.mainBundle objectForInfoDictionaryKey:@"CFBundleVersion"] isEqual:@"101"]) {
                [NSFileManager.defaultManager removeItemAtURL:file(@"Missing.md") error:nil];
            }
        }];
}
@end
