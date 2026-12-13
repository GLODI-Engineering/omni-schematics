/** #503: a trace measured from the viewer uses the window the axes is zoomed to, or the whole run. */
import { describe, expect, it } from "vitest";

import { zoomedWindow } from "./measure-request";

const cache = new Map([
  ["s::I(l1)", { time: Float64Array.from([0, 25e-6, 50e-6, 75e-6, 100e-6]) }],
]);
const axes = (xMin?: number, xMax?: number) => ({
  xMin,
  xMax,
  signals: [{ simId: "s", signalName: "I(l1)" }],
});

describe("zoomedWindow", () => {
  it("is open when the axes shows the whole run", () => {
    expect(zoomedWindow(axes(0, 100e-6), cache)).toEqual({});
    expect(zoomedWindow(axes(), cache)).toEqual({});
  });

  it("is the zoom, to six figures, when the axes is zoomed", () => {
    expect(zoomedWindow(axes(40.000000001e-6, 60.00000000000159e-6), cache)).toEqual({
      from: 4e-5,
      to: 6e-5,
    });
  });

  it("keeps an end open when only the other was moved", () => {
    expect(zoomedWindow(axes(50e-6, 100e-6), cache)).toEqual({ from: 5e-5 });
  });
});
