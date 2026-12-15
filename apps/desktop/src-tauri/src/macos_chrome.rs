use objc2::{
    define_class, msg_send, rc::Retained, runtime::AnyObject, sel, DefinedClass, MainThreadOnly,
};
use objc2_app_kit::{
    NSAutoresizingMaskOptions, NSEvent, NSEventModifierFlags, NSView, NSWindow, NSWindowButton,
    NSWindowStyleMask,
};
use objc2_foundation::{MainThreadMarker, NSObject, NSObjectProtocol, NSPoint, NSRect, NSSize};
use std::cell::RefCell;
use tauri::{WebviewWindow, WindowEvent};

const HEADER_HEIGHT: f64 = 37.0;
// Match the sidebar's 12-point leading edge without moving toolbar icons.
const CONTROLS_LEFT: f64 = 12.0;
const BUTTON_KINDS: [NSWindowButton; 3] = [
    NSWindowButton::CloseButton,
    NSWindowButton::MiniaturizeButton,
    NSWindowButton::ZoomButton,
];

define_class!(
    // SAFETY: NSObject has no subclassing requirements. All actions and ivars
    // are confined to AppKit's main thread and selectors have void(id) signatures.
    #[unsafe(super = NSObject)]
    #[thread_kind = MainThreadOnly]
    #[ivars = Retained<NSWindow>]
    struct WindowActions;

    unsafe impl NSObjectProtocol for WindowActions {}

    impl WindowActions {
        #[unsafe(method(workspaceClose:))]
        fn close(&self, _sender: Option<&AnyObject>) {
            self.ivars().performClose(None);
        }

        #[unsafe(method(workspaceMinimize:))]
        fn minimize(&self, _sender: Option<&AnyObject>) {
            self.ivars().performMiniaturize(None);
        }

        #[unsafe(method(workspaceFullscreen:))]
        fn fullscreen(&self, _sender: Option<&AnyObject>) {
            if NSEvent::modifierFlags_class().contains(NSEventModifierFlags::Option) {
                self.ivars().performZoom(None);
            } else {
                self.ivars().toggleFullScreen(None);
            }
        }
    }
);

struct Controls {
    host: Retained<NSView>,
    // NSControl targets are weak; own the action receiver for the window lifetime.
    _actions: Retained<WindowActions>,
    fullscreen: bool,
}

thread_local! {
    static CONTROLS: RefCell<Option<Controls>> = const { RefCell::new(None) };
}

pub fn install(window: &WebviewWindow) -> tauri::Result<()> {
    window.with_webview(|webview| {
        let mtm = MainThreadMarker::new().expect("Tauri's main-thread webview callback");
        // SAFETY: Tauri owns this live NSWindow during the callback. Retaining it
        // gives the native action receiver an owned reference, not a raw pointer.
        let window = unsafe { Retained::<NSWindow>::retain(webview.ns_window().cast()) }
            .expect("live Tauri NSWindow");
        let Some(content) = window.contentView() else {
            return;
        };
        let bounds = content.bounds();
        let host = NSView::initWithFrame(
            NSView::alloc(mtm),
            NSRect::new(
                NSPoint::new(
                    bounds.origin.x,
                    if content.isFlipped() {
                        bounds.origin.y
                    } else {
                        bounds.origin.y + bounds.size.height - HEADER_HEIGHT
                    },
                ),
                NSSize::new(78.0, HEADER_HEIGHT),
            ),
        );
        // Pin the 37-point native host to the top edge using AppKit's native
        // autoresizing layout. Neither the host nor the buttons need resize hooks.
        host.setAutoresizingMask(if content.isFlipped() {
            NSAutoresizingMaskOptions::ViewMaxYMargin
        } else {
            NSAutoresizingMaskOptions::ViewMinYMargin
        });
        let allocated = WindowActions::alloc(mtm).set_ivars(window.clone());
        // SAFETY: NSObject's init returns this retained subclass instance.
        let actions: Retained<WindowActions> = unsafe { msg_send![super(allocated), init] };
        let selectors = [
            sel!(workspaceClose:),
            sel!(workspaceMinimize:),
            sel!(workspaceFullscreen:),
        ];
        let original_left = window
            .standardWindowButton(NSWindowButton::CloseButton)
            .map(|button| button.frame().origin.x)
            .unwrap_or(CONTROLS_LEFT);
        for (kind, action) in BUTTON_KINDS.into_iter().zip(selectors) {
            let Some(original) = window.standardWindowButton(kind) else {
                continue;
            };
            let Some(button) =
                NSWindow::standardWindowButton_forStyleMask(kind, window.styleMask(), mtm)
            else {
                continue;
            };
            let frame = original.frame();
            button.setFrame(NSRect::new(
                NSPoint::new(
                    frame.origin.x + CONTROLS_LEFT - original_left,
                    (HEADER_HEIGHT - frame.size.height) / 2.0,
                ),
                frame.size,
            ));
            button.setAutoresizingMask(NSAutoresizingMaskOptions::empty());
            // SAFETY: The main-thread receiver is retained in CONTROLS below;
            // all three action selectors are defined above with matching ABI.
            unsafe {
                button.setTarget(Some(&actions));
                button.setAction(Some(action));
            }
            host.addSubview(&button);
            original.setHidden(true);
        }
        content.addSubview(&host);
        CONTROLS.with(|controls| {
            *controls.borrow_mut() = Some(Controls {
                host,
                _actions: actions,
                fullscreen: false,
            })
        });
    })?;
    let handle = window.clone();
    window.on_window_event(move |event| {
        if matches!(event, WindowEvent::Resized(_)) {
            let _ = sync_fullscreen_visibility(&handle);
        }
    });
    sync_fullscreen_visibility(window)
}

fn sync_fullscreen_visibility(window: &WebviewWindow) -> tauri::Result<()> {
    window.with_webview(|webview| {
        // SAFETY: Tauri's callback provides the live window on the main thread.
        let window: &NSWindow = unsafe { &*webview.ns_window().cast() };
        let fullscreen = window.styleMask().contains(NSWindowStyleMask::FullScreen);
        CONTROLS.with(|controls| {
            if let Some(controls) = controls.borrow_mut().as_mut() {
                if controls.fullscreen != fullscreen {
                    // Fullscreen uses AppKit's original floating titlebar. This
                    // changes visibility only; it never repositions any button.
                    controls.host.setHidden(fullscreen);
                    for kind in BUTTON_KINDS {
                        if let Some(original) = window.standardWindowButton(kind) {
                            original.setHidden(!fullscreen);
                        }
                    }
                    controls.fullscreen = fullscreen;
                }
            }
        });
    })
}

pub fn uninstall() {
    CONTROLS.with(|controls| *controls.borrow_mut() = None);
}
