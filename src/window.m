#import <AppKit/AppKit.h>

void setWindowMinimum(NSWindow *window, double width, double height) {
    dispatch_async(dispatch_get_main_queue(), ^{
        window.contentMinSize = NSMakeSize(width, height);
    });
}
