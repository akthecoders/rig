import AppKit
import SwiftUI
import Testing
@testable import HarnessMac

@Test(.enabled(if: ProcessInfo.processInfo.environment["RIG_MAC_TEST"] == "1"))
@MainActor
func incidentRangeStaysTogetherAtCompactWidths() throws {
    _ = NSApplication.shared
    let header = IncidentChartHeader(p95Ms:1234, minutes:.constant(60)) {
        Issue.record("Laying out a chart should not trigger a read.")
    }
    // Compare the actual rendered row height to the system's own one-line
    // control. This also catches a wrapped Range on a wide desktop.
    let control = NSHostingView(rootView:Picker("Range",selection:.constant(60)) {
        ForEach([15,30,60],id:\.self) { Text("\($0)m").tag($0) }
    }.pickerStyle(.segmented).fixedSize())
    let controlSize = control.fittingSize
    let text = NSHostingView(rootView:Text("1,234 ms").font(.title3.bold()).fixedSize()).fittingSize
    let row = max(text.height,controlSize.height)
    try #require(row > 0 && controlSize.width > 0)
    for width: CGFloat in [560,440,260] {
        let host = NSHostingView(rootView:header.frame(width:width))
        let size = host.fittingSize
        #expect(size.width == width)
        #expect(controlSize.width <= size.width)
        if width == 260 {
            // A compact header should use a second row for the complete picker.
            #expect(size.height > row + 8)
            #expect(size.height <= row + 8 + controlSize.height + 2)
        } else {
            #expect(size.height <= row + 2)
        }
        print("Incident chart header \(Int(width)) × \(Int(size.height)), native range control \(Int(controlSize.width)) × \(Int(controlSize.height))")
    }
}
