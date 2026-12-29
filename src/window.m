#import <AppKit/AppKit.h>

void configureWindow(NSWindow *window, double width, double height) {
    dispatch_async(dispatch_get_main_queue(), ^{
        window.contentMinSize = NSMakeSize(width, height);
        __weak NSWindow *owner = window;
        __block BOOL beganWithCommand = NO;
        [NSEvent addLocalMonitorForEventsMatchingMask:NSEventMaskScrollWheel handler:^NSEvent *(NSEvent *event) {
            if (event.window && event.window != owner) return event;
            // WebKit exposes Command but not the gesture phase. Only zoom a gesture that began with Command.
            BOOL command = (event.modifierFlags & NSEventModifierFlagCommand) != 0;
            if (event.phase & (NSEventPhaseBegan | NSEventPhaseMayBegin)) beganWithCommand = command;
            if (event.phase & NSEventPhaseCancelled) beganWithCommand = NO;
            if (event.momentumPhase) {
                BOOL suppress = beganWithCommand || command;
                if (event.momentumPhase & (NSEventPhaseEnded | NSEventPhaseCancelled)) beganWithCommand = NO;
                return suppress ? nil : event;
            }
            if ((event.phase & NSEventPhaseChanged) && beganWithCommand != command) return nil;
            return event;
        }];
    });
}
