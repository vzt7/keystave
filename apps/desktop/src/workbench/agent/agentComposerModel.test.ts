import assert from "node:assert/strict";
import test from "node:test";
import {
  COMPOSER_FOCUSED_MIN_PX,
  COMPOSER_MAX_PX,
  COMPOSER_MIN_PX,
  composerTargetHeight,
} from "./agentComposerModel.ts";

test("the composer opens up to about three lines on focus and folds back to one on blur", () => {
  assert.equal(composerTargetHeight(20, false), COMPOSER_MIN_PX);
  assert.equal(composerTargetHeight(20, true), COMPOSER_FOCUSED_MIN_PX);
  assert.ok(COMPOSER_FOCUSED_MIN_PX > COMPOSER_MIN_PX);
});

test("longer text grows the composer either way, up to the cap", () => {
  assert.equal(composerTargetHeight(90.4, false), 91);
  assert.equal(composerTargetHeight(90, true), 90);
  assert.equal(composerTargetHeight(900, true), COMPOSER_MAX_PX);
  assert.equal(composerTargetHeight(Number.NaN, false), COMPOSER_MIN_PX);
});
