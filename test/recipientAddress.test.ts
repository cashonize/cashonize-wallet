import { Base58AddressFormatVersion, encodeBase58AddressFormat, encodeCashAddress, hexToBin } from "@bitauth/libauth";
import {
  getCashAddressScanError,
  isAddressWithoutTokenSupport,
  isOwnAddress,
  validateRecipientAddress,
  validateTokenRecipientAddress,
} from "../src/utils/payments/recipientAddress";

// One payload in every form a user might paste: plain and token-aware, on both networks
const payload = hexToBin("9402f4bd3c3c97b20fde8e937ecd4c32a448ee0a");
const plainAddress = encodeCashAddress({ prefix: "bitcoincash", type: "p2pkh", payload }).address;
const tokenAddress = encodeCashAddress({ prefix: "bitcoincash", type: "p2pkhWithTokens", payload }).address;
const testnetAddress = encodeCashAddress({ prefix: "bchtest", type: "p2pkh", payload }).address;
const testnetTokenAddress = encodeCashAddress({ prefix: "bchtest", type: "p2pkhWithTokens", payload }).address;
const legacyAddress = encodeBase58AddressFormat(Base58AddressFormatVersion.p2pkh, payload);

describe("validateRecipientAddress", () => {
  it("returns a valid address on the wallet's network unchanged", () => {
    expect(validateRecipientAddress(plainAddress, "bitcoincash")).toBe(plainAddress);
    expect(validateRecipientAddress(tokenAddress, "bitcoincash")).toBe(tokenAddress);
  });

  it("adds the network prefix to an address written without one", () => {
    const withoutPrefix = plainAddress.split(":")[1]!;
    expect(validateRecipientAddress(withoutPrefix, "bitcoincash")).toBe(plainAddress);
    expect(validateRecipientAddress(`  ${plainAddress}  `, "bitcoincash")).toBe(plainAddress);
  });

  it("refuses an address of the other network", () => {
    expect(() => validateRecipientAddress(testnetAddress, "bitcoincash")).toThrow("Not a cashaddress on current network");
    expect(() => validateRecipientAddress(plainAddress, "bchtest")).toThrow("Not a cashaddress on current network");
  });

  it("refuses an address whose checksum does not match", () => {
    const lastChar = plainAddress.at(-1) === "q" ? "p" : "q";
    const corrupted = plainAddress.slice(0, -1) + lastChar;
    expect(() => validateRecipientAddress(corrupted, "bitcoincash")).toThrow("Invalid BCH address provided");
  });

  it("refuses a mainnet payload under the testnet prefix, since the checksum covers the prefix", () => {
    const withoutPrefix = plainAddress.split(":")[1]!;
    expect(() => validateRecipientAddress(withoutPrefix, "bchtest")).toThrow("Invalid BCH address provided");
  });

  // it looks the same as a BTC address, so it gets its own message rather than "invalid"
  it("refuses a legacy address with its own message, also where a token is sent", () => {
    expect(() => validateRecipientAddress(legacyAddress, "bitcoincash")).toThrow("Legacy addresses look the same");
    expect(() => validateTokenRecipientAddress(legacyAddress, "bitcoincash")).toThrow("Legacy addresses look the same");
    expect(getCashAddressScanError(legacyAddress, "bitcoincash")).toMatch("Legacy addresses look the same");
    // a Copay address is BCH-only and the converter refuses it, so it is just invalid
    const copayAddress = encodeBase58AddressFormat(Base58AddressFormatVersion.p2pkhCopayBCH, payload);
    expect(() => validateRecipientAddress(copayAddress, "bitcoincash")).toThrow("Invalid BCH address provided");
  });

  it("refuses an empty destination", () => {
    expect(() => validateRecipientAddress("", "bitcoincash")).toThrow("No destination address provided");
  });
});

describe("validateTokenRecipientAddress", () => {
  it("accepts a token-aware address", () => {
    expect(validateTokenRecipientAddress(tokenAddress, "bitcoincash")).toBe(tokenAddress);
    expect(validateTokenRecipientAddress(testnetTokenAddress, "bchtest")).toBe(testnetTokenAddress);
  });

  it("refuses a plain address, which does not signal the recipient's wallet handles tokens", () => {
    expect(() => validateTokenRecipientAddress(plainAddress, "bitcoincash")).toThrow("Not a Token Address");
  });

  it("checks the network before the address type", () => {
    expect(() => validateTokenRecipientAddress(testnetTokenAddress, "bitcoincash")).toThrow("Not a cashaddress on current network");
  });
});

describe("getCashAddressScanError", () => {
  it("accepts a scanned address or payment URI on the wallet's network", () => {
    expect(getCashAddressScanError(plainAddress, "bitcoincash")).toBeUndefined();
    expect(getCashAddressScanError(`${tokenAddress}?amount=0.1`, "bitcoincash")).toBeUndefined();
  });

  it("refuses a scan from the other network", () => {
    expect(getCashAddressScanError(testnetAddress, "bitcoincash")).toBe("Not a cashaddress on current network");
    expect(getCashAddressScanError(`${testnetAddress}?amount=0.1`, "bitcoincash")).toBe("Not a cashaddress on current network");
  });

  it("refuses a scan that is not a cashaddr at all", () => {
    expect(getCashAddressScanError("https://example.com", "bitcoincash")).toBe("Not a cashaddress on current network");
  });
});

// The send form's warning: it should show exactly where Send would refuse the address as not a token address
describe("isAddressWithoutTokenSupport", () => {
  it("flags a plain address, with or without its prefix", () => {
    expect(isAddressWithoutTokenSupport(plainAddress, "bitcoincash")).toBe(true);
    expect(isAddressWithoutTokenSupport(plainAddress.split(":")[1]!, "bitcoincash")).toBe(true);
    expect(() => validateTokenRecipientAddress(plainAddress, "bitcoincash")).toThrow("Not a Token Address");
  });

  it("leaves a token address alone", () => {
    expect(isAddressWithoutTokenSupport(tokenAddress, "bitcoincash")).toBe(false);
    expect(isAddressWithoutTokenSupport(testnetTokenAddress, "bchtest")).toBe(false);
  });

  // those are refused on Send with their own reason, not as a missing token address
  it("leaves addresses that are invalid for another reason alone", () => {
    expect(isAddressWithoutTokenSupport("", "bitcoincash")).toBe(false);
    expect(isAddressWithoutTokenSupport(plainAddress.slice(0, -3), "bitcoincash")).toBe(false);
    expect(isAddressWithoutTokenSupport(testnetAddress, "bitcoincash")).toBe(false);
    expect(isAddressWithoutTokenSupport(legacyAddress, "bitcoincash")).toBe(false);
  });
});

describe("isOwnAddress", () => {
  const owns = (address: string) => address === plainAddress || address === tokenAddress;

  it("asks about the address read out of a payment request, its prefix added when typed without", () => {
    expect(isOwnAddress(`${tokenAddress}?amount=1`, "bitcoincash", owns)).toBe(true);
    expect(isOwnAddress(plainAddress.replace("bitcoincash:", ""), "bitcoincash", owns)).toBe(true);
  });

  it("says nothing for another address, another network or anything that is no address", () => {
    expect(isOwnAddress(plainAddress, "bitcoincash", () => false)).toBe(false);
    expect(isOwnAddress(testnetAddress, "bitcoincash", () => true)).toBe(false);
    expect(isOwnAddress("not an address", "bitcoincash", () => true)).toBe(false);
  });
});
