import { test } from "node:test";
import assert from "node:assert/strict";
import { nextPlanStart } from "../web/src/dates.ts";

const TODAY = "2026-12-07"; // a Monday

test("without lists the next Saturday is suggested", () => {
  assert.equal(nextPlanStart([], TODAY), "2026-12-12");
});

test("a new list starts the day after the latest list ends, wherever it sits in the array", () => {
  const plans = [{ end_date: "2026-12-11" }, { end_date: "2026-12-18" }, { end_date: "2026-12-04" }];
  assert.equal(nextPlanStart(plans, TODAY), "2026-12-19");
});

test("a list ending today is followed by tomorrow", () => {
  assert.equal(nextPlanStart([{ end_date: TODAY }], TODAY), "2026-12-08");
});

test("never before today when the latest list is over", () => {
  assert.equal(nextPlanStart([{ end_date: "2026-11-13" }], TODAY), TODAY);
  assert.equal(nextPlanStart([{ end_date: "2026-12-06" }], TODAY), TODAY);
});
