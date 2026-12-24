import Foundation

// Colors and words for the ready-made screens. Plain Swift, so it is tested
// on Linux. The Android, React Native and Flutter SDKs follow the same rules.

/// The screens' colors, as 0xRRGGBB.
struct Look: Equatable {
    let fill, onFill, ground, card, ink, muted, line, alert: Int
    /// The unread mark: the fill, unless that is hard to see on a card.
    var mark: Int { Self.contrast(fill, card) >= 3 ? fill : ink }

    // Stored for every workspace that never picked a color (the widget has the same rule).
    private static let stock = 0x2F5BFF
    private static let green = 0x1D5540

    static func of(accent: String?, dark: Bool) -> Look {
        let hexed = hex(accent)
        let picked = hexed == nil || hexed == stock ? green : hexed!
        let ground = dark ? 0x151816 : 0xFFFFFF
        let ink = dark ? 0xEDEFEA : 0x18211C
        // A color that would vanish on this ground gives way to the ink.
        let fill = contrast(picked, ground) >= 1.25 ? picked : ink
        return Look(fill: fill, onFill: contrast(0xFFFFFF, fill) >= 4.5 ? 0xFFFFFF : 0x18211C,
                    ground: ground, card: dark ? 0x212622 : 0xF3F4F1, ink: ink,
                    muted: dark ? 0xA3ABA5 : 0x5F6862, line: dark ? 0x333A35 : 0xDFE2DD,
                    alert: dark ? 0xF08A95 : 0xB3283A)
    }

    static func hex(_ s: String?) -> Int? {
        guard let t = s?.trimmingCharacters(in: .whitespaces), t.hasPrefix("#") else { return nil }
        var h = String(t.dropFirst())
        if h.count == 3 { h = h.map { "\($0)\($0)" }.joined() }
        guard h.count == 6, h.allSatisfy(\.isHexDigit) else { return nil }
        return Int(h, radix: 16)
    }

    private static func lum(_ rgb: Int) -> Double {
        zip([16, 8, 0], [0.2126, 0.7152, 0.0722]).reduce(0) { sum, p in
            let v = Double((rgb >> p.0) & 255) / 255
            return sum + p.1 * (v <= 0.04045 ? v / 12.92 : pow((v + 0.055) / 1.055, 2.4))
        }
    }

    static func contrast(_ a: Int, _ b: Int) -> Double {
        let (x, y) = (lum(a), lum(b))
        return (max(x, y) + 0.05) / (min(x, y) + 0.05)
    }
}

/// The words for a language tag ("pt-BR", then "pt", then English).
struct Words {
    let tag: String
    private let table: [String: String]
    private static let english = CrumbStrings.table["en"]!

    init(_ tag: String) {
        var k = tag.replacingOccurrences(of: "_", with: "-").lowercased()
        var found: String?
        while !k.isEmpty, found == nil {
            found = CrumbStrings.table.keys.first { $0.lowercased() == k }
            k = k.lastIndex(of: "-").map { String(k[..<$0]) } ?? ""
        }
        self.tag = found ?? "en"
        table = CrumbStrings.table[self.tag]!
    }

    subscript(key: String) -> String { table[key] ?? Self.english[key] ?? key }

    func error(_ e: Error) -> String {
        switch e as? CrumbError {
        case .offline: return self["errOffline"]
        case .notIdentified: return self["errSignIn"]
        case .refused("submitter_blocked"): return self["errBlocked"]
        case .refused("file_too_large"): return self["errTooBig"]
        case .refused("missing_body"): return self["errNoBody"]
        case .refused(let code) where code.hasPrefix("jwt_"): return self["errSignIn"]
        default: return self["errServer"]
        }
    }
}
