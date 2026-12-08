#import <AppKit/AppKit.h>

@interface CorpusDockTilePlugin : NSObject <NSDockTilePlugIn>
@end

@implementation CorpusDockTilePlugin {
    BOOL rendering;
}

- (void)setDockTile:(NSDockTile *)tile {
    if (!tile || rendering) {
        return;
    }

    NSBundle *bundle = [NSBundle bundleForClass:CorpusDockTilePlugin.class];
    NSURL *iconURL = [bundle URLForResource:@"Book" withExtension:@"png"];
    if (!iconURL) {
        return;
    }
    NSImage *image = [[NSImage alloc] initWithContentsOfURL:iconURL];
    if (!image) {
        return;
    }

    NSImageView *view = [NSImageView imageViewWithImage:image];
    view.frame = NSMakeRect(0, 0, tile.size.width, tile.size.height);
    view.imageScaling = NSImageScaleProportionallyUpOrDown;
    rendering = YES;
    tile.contentView = view;
    [tile display];
    rendering = NO;
}

@end
