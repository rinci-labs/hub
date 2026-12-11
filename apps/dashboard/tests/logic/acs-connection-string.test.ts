import { describe, expect, it } from "bun:test";

import { parseAcsConnectionString } from "@/dashboard/tenant-page";

describe("parseAcsConnectionString", () => {
  it("splits the endpoint and access key", () => {
    expect(parseAcsConnectionString("endpoint=https://acme.communication.azure.com/;accesskey=abc+/=")).toEqual({
      endpoint: "https://acme.communication.azure.com",
      accessKey: "abc+/=",
    });
  });

  it("ignores key case, order, spaces and a trailing separator", () => {
    expect(parseAcsConnectionString(" AccessKey=k== ; Endpoint=https://a.communication.azure.com ;")).toEqual({
      endpoint: "https://a.communication.azure.com",
      accessKey: "k==",
    });
  });

  it("returns null when a part is missing", () => {
    expect(parseAcsConnectionString("endpoint=https://a.communication.azure.com")).toBeNull();
    expect(parseAcsConnectionString("accesskey=k")).toBeNull();
    expect(parseAcsConnectionString("just a key")).toBeNull();
  });
});
