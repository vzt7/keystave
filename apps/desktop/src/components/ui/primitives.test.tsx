import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, expect, test } from "vitest"
import { HUD_PORTAL_ID } from "#lib/portal"
import { renderShadcnSwitchHtml } from "../../shadcnPrimitives.ts"
import { Badge } from "./badge.tsx"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "./dropdown-menu.tsx"
import { Input } from "./input.tsx"
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverTitle,
  PopoverTrigger,
} from "./popover.tsx"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "./select.tsx"
import { Switch } from "./switch.tsx"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "./tabs.tsx"
import { Textarea } from "./textarea.tsx"

let portal: HTMLElement

beforeEach(() => {
  portal = document.createElement("div")
  portal.id = HUD_PORTAL_ID
  document.body.append(portal)
})

afterEach(() => {
  cleanup()
  portal.remove()
})

test("standalone, labeled and plugin switches share one track and thumb", () => {
  render(<>
    <Switch aria-label="Standalone" />
    <Switch nativeButton render={<button type="button" />} defaultChecked>Show sources</Switch>
  </>)
  portal.innerHTML = renderShadcnSwitchHtml({ checked: true, labelHtml: "Plugin" })
  const standalone = screen.getByRole("switch", { name: "Standalone" })
  const labeled = screen.getByRole("switch", { name: "Show sources" })
  const plugin = screen.getByRole("button", { name: "Plugin" })
  for (const control of [standalone, labeled, plugin]) {
    expect(control.matches('.ks-ui-switch[data-slot="switch"]')).toBe(true)
    expect(control.querySelector('.ks-toggle-track > .ks-toggle-thumb[data-slot="switch-thumb"]')).not.toBeNull()
  }
  expect(plugin.getAttribute("aria-pressed")).toBe("true")
  expect(labeled.getAttribute("aria-checked")).toBe("true")
  fireEvent.click(labeled)
  expect(labeled.getAttribute("aria-checked")).toBe("false")
  fireEvent.click(standalone)
  expect(standalone.getAttribute("aria-checked")).toBe("true")
})

test("inline form and display primitives render with expected slots", () => {
  const { container } = render(
    <div>
      <Input placeholder="Title" defaultValue="Draft" />
      <Textarea placeholder="Notes" rows={2} />
      <Badge variant="warning">Stale</Badge>
      <Switch defaultChecked aria-label="Enable option" />
      <Tabs defaultValue="a">
        <TabsList>
          <TabsTrigger value="a">Tab A</TabsTrigger>
          <TabsTrigger value="b">Tab B</TabsTrigger>
        </TabsList>
        <TabsContent value="a">Panel A</TabsContent>
        <TabsContent value="b">Panel B</TabsContent>
      </Tabs>
    </div>
  )

  expect(container.querySelector('[data-slot="input"]')).not.toBeNull()
  expect(container.querySelector('[data-slot="textarea"]')).not.toBeNull()
  expect(container.querySelector('[data-slot="badge"]')?.textContent).toBe("Stale")
  expect(container.querySelector('[data-slot="switch"]')).not.toBeNull()
  expect(container.querySelector('[data-slot="tabs-list"] [data-slot="tab-slider"]')).not.toBeNull()
  expect(screen.getByText("Panel A")).not.toBeNull()
})

test("overlay primitives portal into #ks-react-portal by default", () => {
  render(
    <>
      <Popover defaultOpen>
        <PopoverTrigger>Open popover</PopoverTrigger>
        <PopoverContent>
          <PopoverTitle>Confirm</PopoverTitle>
          <PopoverDescription>Inside portal</PopoverDescription>
        </PopoverContent>
      </Popover>
      <DropdownMenu defaultOpen>
        <DropdownMenuTrigger>Open menu</DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem>Menu item</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <Select defaultOpen defaultValue="causes">
        <SelectTrigger aria-label="Relation">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="causes">Causes</SelectItem>
          <SelectItem value="falsifies">Falsifies</SelectItem>
        </SelectContent>
      </Select>
    </>
  )

  expect(portal.querySelector('[data-slot="popover-content"]')).not.toBeNull()
  expect(portal.querySelector('[data-slot="dropdown-menu-content"]')).not.toBeNull()
  expect(portal.querySelector('[data-slot="select-content"]')).not.toBeNull()

  const selectPos = portal.querySelector('[data-slot="select-positioner"]') as HTMLElement | null
  expect(selectPos?.style.position).toBe("fixed")
  expect(selectPos?.getAttribute("data-align")).toBe("start")

  // Both Select and DropdownMenu render a unified sliding hover pill that tracks pointer hover
  const selectList = portal.querySelector('[data-slot="select-list"]') as HTMLElement | null
  const selectPill = selectList?.querySelector('[data-slot="menu-hover-pill"]') as HTMLElement | null
  const falsifiesItem = selectList?.querySelectorAll<HTMLElement>('[data-slot="select-item"]')[1] ?? null
  expect(selectList?.getAttribute("data-has-hover-pill")).toBe("true")
  expect(selectPill).not.toBeNull()
  expect(falsifiesItem).not.toBeNull()
  fireEvent.mouseOver(falsifiesItem!)
  expect(selectPill?.style.opacity).toBe("1")
  fireEvent.mouseLeave(selectList!)
  expect(selectPill?.style.opacity).toBe("0")

  const menuList = portal.querySelector('[data-slot="dropdown-menu-list"]') as HTMLElement | null
  const menuPill = menuList?.querySelector('[data-slot="menu-hover-pill"]') as HTMLElement | null
  const menuItem = menuList?.querySelector<HTMLElement>('[data-slot="dropdown-menu-item"]') ?? null
  expect(menuList?.getAttribute("data-has-hover-pill")).toBe("true")
  expect(menuPill).not.toBeNull()
  fireEvent.mouseOver(menuItem!)
  expect(menuPill?.style.opacity).toBe("1")
  fireEvent.mouseLeave(menuList!)
  expect(menuPill?.style.opacity).toBe("0")
})
