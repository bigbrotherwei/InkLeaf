// Confine WebKit's native Copy IPC to a process-specific pasteboard in this test.
#import <AppKit/AppKit.h>
#import <objc/runtime.h>

void usePrivateCopyPasteboard(void) {
    NSPasteboard *isolated = [NSPasteboard pasteboardWithUniqueName];
    Method named = class_getClassMethod(NSPasteboard.class, @selector(pasteboardWithName:));
    IMP original = method_getImplementation(named);
    method_setImplementation(named, imp_implementationWithBlock(^NSPasteboard *(id cls, NSString *name) {
        if ([name isEqual:NSPasteboardNameGeneral]) return isolated;
        return ((NSPasteboard *(*)(id,SEL,NSString *))original)(cls, @selector(pasteboardWithName:), name);
    }));
    method_setImplementation(class_getClassMethod(NSPasteboard.class,@selector(generalPasteboard)),
        imp_implementationWithBlock(^NSPasteboard *(id cls){ return isolated; }));
}
