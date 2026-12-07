import assert from "node:assert/strict";
import test from "node:test";
import {
  COMPOSER_FOCUSED_MIN_PX,
  COMPOSER_MAX_PX,
  COMPOSER_MIN_PX,
  classifyAgentQuickFocusKey,
  composerShouldExpand,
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

test("a draft keeps the composer open after blur; an empty or blank box folds", () => {
  assert.equal(composerShouldExpand(true, ""), true);
  assert.equal(composerShouldExpand(false, "draft"), true);
  assert.equal(composerShouldExpand(false, ""), false);
  assert.equal(composerShouldExpand(false, "  \n "), false);
});

test("classifyAgentQuickFocusKey handles plain Enter and / without hijacking inputs, modifiers, or buttons", () => {
  const base = {
    inEditableTarget: false,
    inInteractiveControl: false,
  };
  assert.equal(classifyAgentQuickFocusKey({ ...base, key: "Enter" }), "focus");
  assert.equal(classifyAgentQuickFocusKey({ ...base, key: "Enter", shiftKey: true }), null);
  assert.equal(classifyAgentQuickFocusKey({ ...base, key: "Enter", metaKey: true }), null);
  assert.equal(classifyAgentQuickFocusKey({ ...base, key: "Enter", isComposing: true }), null);
  assert.equal(
    classifyAgentQuickFocusKey({ ...base, key: "Enter", inInteractiveControl: true }),
    null,
    "Enter on a focused button/link/summary must keep native activation",
  );
  assert.equal(classifyAgentQuickFocusKey({ ...base, key: "/" }), "slash");
  assert.equal(classifyAgentQuickFocusKey({ ...base, key: "、", code: "Slash" }), "slash");
  assert.equal(classifyAgentQuickFocusKey({ ...base, key: "?", code: "Slash", shiftKey: true }), null);
  assert.equal(
    classifyAgentQuickFocusKey({ ...base, key: "/", inInteractiveControl: true }),
    "slash",
    "/ on a non-editable button can still jump into composer",
  );
  assert.equal(
    classifyAgentQuickFocusKey({ ...base, key: "/", inEditableTarget: true }),
    null,
    "never hijack editable inputs",
  );
  assert.equal(classifyAgentQuickFocusKey({ ...base, key: "a" }), null);
});
