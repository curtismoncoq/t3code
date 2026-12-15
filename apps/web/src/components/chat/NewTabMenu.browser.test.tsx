import "~/index.css";

import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { useMainBrowsers } from "~/mainBrowserTabs";
import { NewTabMenu } from "./NewTabMenu";
import { ThreadPaneContext } from "./threadPaneContext";

const browser = { key: "browser:mine", owner: "thread-a", tabId: "tab-mine", unread: false };
const other = { key: "browser:other", owner: "thread-b", tabId: "tab-other", unread: false };

async function renderMenu(focused: boolean) {
  const listeners = new Set<(action: string) => void>();
  window.desktopBridge = {
    onMenuAction: (listener: (action: string) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  } as unknown as NonNullable<typeof window.desktopBridge>;
  useMainBrowsers.setState({ tabs: { [browser.key]: browser, [other.key]: other } });
  const select = vi.fn();
  const screen = await render(
    <ThreadPaneContext value={{ focused, browser, select } as never}>
      <NewTabMenu agent={undefined} terminal={() => {}} browser={() => {}} groupsEnabled />
      <div tabIndex={0} data-preview-server-tab={browser.tabId} data-testid="mine" />
      <div tabIndex={0} data-preview-server-tab={other.tabId} data-testid="other" />
    </ThreadPaneContext>,
  );
  return {
    select,
    forwardFrom(guest: "mine" | "other") {
      document.querySelector<HTMLElement>(`[data-testid="${guest}"]`)!.focus();
      for (const listener of listeners) listener("rightPanel.new");
    },
    async [Symbol.asyncDispose]() {
      await screen[Symbol.asyncDispose]();
      delete window.desktopBridge;
      useMainBrowsers.setState({ tabs: {} });
    },
  };
}

describe("NewTabMenu", () => {
  it("opens from a forwarded new tab chord when this pane's page has focus", async () => {
    await using menu = await renderMenu(false);

    menu.forwardFrom("other");
    expect(menu.select).not.toHaveBeenCalled();
    await expect.element(page.getByRole("menu")).not.toBeInTheDocument();

    menu.forwardFrom("mine");
    await expect.element(page.getByRole("menu")).toBeVisible();
    expect(menu.select).toHaveBeenCalledExactlyOnceWith(browser.key);
  });

  it("leaves the focused pane selected", async () => {
    await using menu = await renderMenu(true);

    menu.forwardFrom("mine");
    await expect.element(page.getByRole("menu")).toBeVisible();
    expect(menu.select).not.toHaveBeenCalled();
  });
});
