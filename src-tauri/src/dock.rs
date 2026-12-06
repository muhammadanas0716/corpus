use anyhow::{Context, Result};
use objc2::{AnyThread, MainThreadMarker};
use objc2_app_kit::{NSApplication, NSImage, NSImageScaling, NSImageView};
use objc2_foundation::{NSData, NSPoint, NSRect};

pub fn show_book() -> Result<()> {
    let main =
        MainThreadMarker::new().context("Dock artwork must be configured on the main thread")?;
    let book = NSData::with_bytes(include_bytes!("../icons/128x128@2x.png"));
    let image =
        NSImage::initWithData(NSImage::alloc(), &book).context("Could not load the pixel book")?;
    let app = NSApplication::sharedApplication(main);
    let tile = app.dockTile();
    let view = NSImageView::imageViewWithImage(&image, main);
    view.setFrame(NSRect::new(NSPoint::ZERO, tile.size()));
    view.setImageScaling(NSImageScaling::ScaleProportionallyUpOrDown);

    // Draw the alpha artwork directly instead of using the system's bundle-icon renderer.
    tile.setContentView(Some(&view));
    tile.display();
    Ok(())
}
