import { describe, expect, it } from "vitest";
import { DELIVERY_NEXT, deliveryAssignSchema, distanceKm, etaMinutes } from "./delivery.js";

describe("delivery rules", () => {
  it("measures distance over the earth and gives a rough arrival time", () => {
    // Austin Capitol to the airport is about 11 km in a straight line
    const km = distanceKm({ lat: 30.2747, lng: -97.7404 }, { lat: 30.1975, lng: -97.6664 });
    expect(km).toBeGreaterThan(10);
    expect(km).toBeLessThan(12);
    expect(distanceKm({ lat: 1, lng: 1 }, { lat: 1, lng: 1 })).toBe(0);
    expect(etaMinutes(10)).toBe(32);
    expect(etaMinutes(0)).toBe(1);
  });

  it("never lets a finished delivery move again, and only hands over a parcel that was picked up", () => {
    for (const done of ["DELIVERED", "FAILED", "CANCELLED"] as const) expect(DELIVERY_NEXT[done]).toEqual([]);
    expect(DELIVERY_NEXT.ASSIGNED).not.toContain("DELIVERED");
  });

  it("accepts only an https trip link for a Bolt rider", () => {
    const bolt = { service: "BOLT", riderName: "Sam", riderPhone: "5125550142" };
    expect(deliveryAssignSchema.safeParse(bolt).success).toBe(true);
    expect(deliveryAssignSchema.safeParse({ ...bolt, trackingUrl: "https://bolt.eu/t/abc" }).success).toBe(true);
    expect(deliveryAssignSchema.safeParse({ ...bolt, trackingUrl: "javascript:alert(1)" }).success).toBe(false);
    expect(deliveryAssignSchema.safeParse({ ...bolt, trackingUrl: "http://bolt.eu/t/abc" }).success).toBe(false);
  });
});
