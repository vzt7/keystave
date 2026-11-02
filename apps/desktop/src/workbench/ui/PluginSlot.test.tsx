import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { PluginSlot } from "./PluginSlot.tsx";

afterEach(cleanup);

test("PluginSlot hands its empty host to the mounter and tears down on unmount", () => {
  const teardown = vi.fn();
  const mount = vi.fn((host: HTMLElement) => {
    host.innerHTML = "<p class=\"plugin-content\">plugin</p>";
    return teardown;
  });

  const { container, unmount } = render(
    <div data-react-island="test">
      <PluginSlot slot="sidebar.tab" mount={mount} />
    </div>,
  );
  const host = container.querySelector<HTMLElement>('[data-plugin-host="sidebar.tab"]');
  expect(host).not.toBeNull();
  expect(mount).toHaveBeenCalledTimes(1);
  expect(mount).toHaveBeenCalledWith(host);
  expect(host?.querySelector(".plugin-content")).not.toBeNull();

  unmount();
  expect(teardown).toHaveBeenCalledTimes(1);
  expect(host?.childElementCount).toBe(0);
});
