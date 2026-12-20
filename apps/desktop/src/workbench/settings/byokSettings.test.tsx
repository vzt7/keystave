// BYOK provider preset tab slider synchronization test.
import { expect, test } from "vitest";
import { syncProviderPresetCardsHighlight } from "./byokSettings.ts";

test("syncProviderPresetCardsHighlight updates slider attribute, active class, and aria-selected", () => {
  document.body.innerHTML = `
    <div class="ks-byok-provider-cards" id="byok-provider-preset-cards" role="tablist" data-active-provider-preset="openai-compatible">
      <span class="ks-byok-provider-slider" aria-hidden="true"></span>
      <button type="button" class="ks-provider-preset-btn active" role="tab" aria-selected="true" data-provider-preset="openai-compatible"></button>
      <button type="button" class="ks-provider-preset-btn" role="tab" aria-selected="false" data-provider-preset="openai"></button>
    </div>
  `;

  const container = document.getElementById("byok-provider-preset-cards")!;
  const compatBtn = container.querySelector<HTMLElement>('[data-provider-preset="openai-compatible"]')!;
  const openaiBtn = container.querySelector<HTMLElement>('[data-provider-preset="openai"]')!;

  syncProviderPresetCardsHighlight("openai");
  expect(container.getAttribute("data-active-provider-preset")).toBe("openai");
  expect(compatBtn.classList.contains("active")).toBe(false);
  expect(compatBtn.getAttribute("aria-selected")).toBe("false");
  expect(openaiBtn.classList.contains("active")).toBe(true);
  expect(openaiBtn.getAttribute("aria-selected")).toBe("true");
  syncProviderPresetCardsHighlight("openai-compatible");
  expect(container.getAttribute("data-active-provider-preset")).toBe("openai-compatible");
  expect(compatBtn.classList.contains("active")).toBe(true);
  expect(compatBtn.getAttribute("aria-selected")).toBe("true");
});
