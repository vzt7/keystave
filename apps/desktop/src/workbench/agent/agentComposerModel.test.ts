import assert from "node:assert/strict";
import test from "node:test";
import {
  COMPOSER_FOCUSED_MIN_PX,
  COMPOSER_MAX_PX,
  COMPOSER_MIN_PX,
  classifyAgentQuickFocusKey,
  composerShouldExpand,
  composerShouldScroll,
  composerTargetHeight,
  computePopoverScrollTop,
  resolveComposerContentHeight,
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

test("resolveComposerContentHeight preserves shrinking collapse while catching live overflow", () => {
  assert.equal(resolveComposerContentHeight(120, 120, 120), 120);
  assert.equal(
    resolveComposerContentHeight(48, 120, 120),
    48,
    "shrinking from a taller box where scrollHeight === clientHeight keeps mirror height",
  );
  assert.equal(
    resolveComposerContentHeight(144, 192, 144),
    192,
    "if live text overflows the mirror estimate, live scrollHeight prevents clipping",
  );
  assert.equal(resolveComposerContentHeight(Number.NaN, 0, 0), 0);
  assert.equal(resolveComposerContentHeight(-10, Number.NaN, 64), 0);
});

test("composerShouldScroll enables vertical scrolling at the cap or whenever content overflows", () => {
  assert.equal(composerShouldScroll(64, 64, 64, 64), false);
  assert.equal(
    composerShouldScroll(96, 96, 96, 64),
    false,
    "mid-transition growth to target 96 while box is still 64px does not flash scrollbars",
  );
  assert.equal(
    composerShouldScroll(24, 64, 64, 120),
    false,
    "mid-transition collapse back to 64px does not flash scrollbars",
  );
  assert.equal(composerShouldScroll(168, COMPOSER_MAX_PX, 168, 168), true);
  assert.equal(composerShouldScroll(240, COMPOSER_MAX_PX, 240, 168), true);
  assert.equal(composerShouldScroll(145, 144, 144, 144), true);
  assert.equal(
    composerShouldScroll(120, 120, 144, 120),
    true,
    "genuine scrollHeight overflow past target/clientHeight unlocks scrolling",
  );
  assert.equal(
    composerShouldScroll(120, 120, 121, 120),
    false,
    "1px sub-pixel rounding slack does not trigger premature scrollbars",
  );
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

test("computePopoverScrollTop keeps active item inside the viewport across downward, upward, wrap, oversized, and degenerate cases", () => {
  assert.equal(
    computePopoverScrollTop({
      scrollTop: 0,
      clientHeight: 120,
      itemTop: 100,
      itemHeight: 34,
    }),
    18,
    "scrolls down just enough to reveal an item overflowing the bottom edge",
  );

  assert.equal(
    computePopoverScrollTop({
      scrollTop: 18,
      clientHeight: 120,
      itemTop: 65,
      itemHeight: 34,
    }),
    18,
    "keeps scrollTop steady when item is already within the padded viewport",
  );

  assert.equal(
    computePopoverScrollTop({
      scrollTop: 96,
      clientHeight: 120,
      itemTop: 65,
      itemHeight: 34,
    }),
    61,
    "scrolls up to reveal an item above the padded top edge",
  );

  assert.equal(
    computePopoverScrollTop({
      scrollTop: 180,
      clientHeight: 120,
      itemTop: 30,
      itemHeight: 34,
      isFirst: true,
    }),
    0,
    "selecting the first item resets to 0 so the header stays visible",
  );

  assert.equal(
    computePopoverScrollTop({
      scrollTop: 0,
      clientHeight: 120,
      itemTop: 310,
      itemHeight: 34,
    }),
    228,
    "wrapping from top to bottom jumps cleanly to show the last item",
  );

  assert.equal(
    computePopoverScrollTop({
      scrollTop: 0,
      clientHeight: 120,
      itemTop: 100,
      itemHeight: 150,
    }),
    96,
    "oversized item aligns its top edge instead of pushing its top above the scrollport",
  );

  assert.equal(
    computePopoverScrollTop({
      scrollTop: 25,
      clientHeight: 0,
      itemTop: 100,
      itemHeight: 34,
    }),
    25,
    "zero clientHeight leaves scrollTop unchanged",
  );

  assert.equal(
    computePopoverScrollTop({
      scrollTop: Number.NaN,
      clientHeight: 120,
      itemTop: Number.NaN,
      itemHeight: 34,
    }),
    0,
    "non-finite inputs clamp cleanly to 0",
  );
});
