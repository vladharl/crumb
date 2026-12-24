package com.crumb.sdk

import kotlin.math.pow

// Colors and words for the ready-made screens. Plain Kotlin, so it is tested
// without Android. The iOS, React Native and Flutter SDKs follow the same rules.

/** The screens' colors, as 0xAARRGGBB. */
data class Look(val fill: Int, val onFill: Int, val ground: Int, val card: Int, val ink: Int, val muted: Int, val line: Int, val alert: Int) {
    /** The unread mark: the fill, unless that is hard to see on a card. */
    val mark: Int get() = if (contrast(fill, card) >= 3) fill else ink

    companion object {
        // Stored for every workspace that never picked a color (the widget has the same rule).
        private const val STOCK = 0x2F5BFF
        private const val GREEN = 0x1D5540

        fun of(accent: String?, dark: Boolean): Look {
            val picked = hex(accent)?.takeIf { it != STOCK } ?: GREEN
            val ground = if (dark) 0x151816 else 0xFFFFFF
            val ink = if (dark) 0xEDEFEA else 0x18211C
            // A color that would vanish on this ground gives way to the ink.
            val fill = if (contrast(picked, ground) >= 1.25) picked else ink
            return Look(
                fill = opaque(fill), onFill = opaque(if (contrast(0xFFFFFF, fill) >= 4.5) 0xFFFFFF else 0x18211C),
                ground = opaque(ground), card = opaque(if (dark) 0x212622 else 0xF3F4F1), ink = opaque(ink),
                muted = opaque(if (dark) 0xA3ABA5 else 0x5F6862), line = opaque(if (dark) 0x333A35 else 0xDFE2DD),
                alert = opaque(if (dark) 0xF08A95 else 0xB3283A),
            )
        }

        fun hex(s: String?): Int? {
            val h = Regex("^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$").find(s?.trim() ?: "")?.groupValues?.get(1) ?: return null
            return (if (h.length == 3) h.map { "$it$it" }.joinToString("") else h).toInt(16)
        }

        private fun opaque(rgb: Int) = rgb or (0xFF shl 24)

        private fun lum(rgb: Int): Double = listOf(16 to 0.2126, 8 to 0.7152, 0 to 0.0722).sumOf { (shift, w) ->
            val v = ((rgb shr shift) and 255) / 255.0
            w * if (v <= 0.04045) v / 12.92 else ((v + 0.055) / 1.055).pow(2.4)
        }

        fun contrast(a: Int, b: Int): Double {
            val (hi, lo) = listOf(lum(a), lum(b)).sortedDescending()
            return (hi + 0.05) / (lo + 0.05)
        }
    }
}

/** The words for a language tag ("pt-BR", then "pt", then English). */
class Words(tag: String) {
    private val table: Map<String, String>
    val tag: String

    init {
        var k = tag.replace('_', '-')
        while (k.isNotEmpty() && CrumbStrings.table.keys.none { it.equals(k, ignoreCase = true) }) k = k.substringBeforeLast('-', "")
        this.tag = CrumbStrings.table.keys.firstOrNull { it.equals(k, ignoreCase = true) } ?: "en"
        table = CrumbStrings.table.getValue(this.tag)
    }

    operator fun get(key: String): String = table[key] ?: CrumbStrings.table.getValue("en")[key] ?: key

    fun error(e: Throwable): String = this[when (val code = (e as? CrumbException)?.code) {
        "offline" -> "errOffline"
        "submitter_blocked" -> "errBlocked"
        "file_too_large" -> "errTooBig"
        "missing_body" -> "errNoBody"
        "not_identified", "token_unavailable" -> "errSignIn"
        else -> if (code != null && code.startsWith("jwt_")) "errSignIn" else "errServer"
    }]
}
