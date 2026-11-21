import { describe, expect, test } from "bun:test"
import {
  formatMoney,
  parseAmount,
  toDecimalString,
  toNumber,
} from "../src/money"

describe("parseAmount", () => {
  test("parses whole and fractional values", () => {
    expect(parseAmount("12.34", 2)).toBe(1234n)
    expect(parseAmount("12", 2)).toBe(1200n)
    expect(parseAmount(".5", 2)).toBe(50n)
    expect(parseAmount("-0.01", 2)).toBe(-1n)
    expect(parseAmount("1,234,567.8", 2)).toBe(123456780n)
  })

  test("handles 18-decimal tokens without precision loss", () => {
    expect(parseAmount("1.000000000000000001", 18)).toBe(1000000000000000001n)
    expect(parseAmount("123456789.123456789123456789", 18)).toBe(
      123456789123456789123456789n,
    )
  })

  test("zero-decimal currencies", () => {
    expect(parseAmount("35000", 0)).toBe(35000n)
    expect(parseAmount("35000.4", 0)).toBeNull()
    expect(parseAmount("35000.5", 0, { round: true })).toBe(35001n)
  })

  test("rejects garbage and too many decimals", () => {
    expect(parseAmount("abc", 2)).toBeNull()
    expect(parseAmount("", 2)).toBeNull()
    expect(parseAmount("1.2.3", 2)).toBeNull()
    expect(parseAmount("1.234", 2)).toBeNull()
    expect(parseAmount("1.235", 2, { round: true })).toBe(124n)
  })

  test("accepts numbers including exponent notation", () => {
    expect(parseAmount(0.1, 2)).toBe(10n)
    expect(parseAmount(1e-7, 8)).toBe(10n)
  })
})

describe("toDecimalString", () => {
  test("round-trips", () => {
    expect(toDecimalString(1234n, 2)).toBe("12.34")
    expect(toDecimalString(1200n, 2)).toBe("12")
    expect(toDecimalString(1200n, 2, 2)).toBe("12.00")
    expect(toDecimalString(-1n, 2)).toBe("-0.01")
    expect(toDecimalString("1000000000000000001", 18)).toBe(
      "1.000000000000000001",
    )
    expect(toDecimalString(35000n, 0)).toBe("35000")
  })

  test("toNumber", () => {
    expect(toNumber(1234n, 2)).toBe(12.34)
  })
})

describe("formatMoney", () => {
  test("drops .00 for whole amounts, keeps real cents", () => {
    expect(formatMoney(1500000, "IDR")).not.toContain(".00")
    expect(formatMoney(74, "USD")).not.toContain(".00")
    expect(formatMoney(74.25, "USD")).toContain("74.25")
    expect(formatMoney(74.5, "USD")).toContain("74.50")
  })
})
