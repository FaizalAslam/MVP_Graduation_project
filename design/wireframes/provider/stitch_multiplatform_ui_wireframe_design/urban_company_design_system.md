---
name: "Urban Company Design System"
description: "Clean, high-trust light-mode service marketplace design system with crisp white surfaces, deep charcoal ink, and signature Urban Company violet accents."
---

## Overview

The Urban Company design system embodies a **Corporate / Modern** and **Minimalist** aesthetic built for a high-trust home services marketplace. It pairs generous white breathing room and hairline borders with unmistakable **Urban Company Violet** (`#6E42E5`) primary actions and **Deep Charcoal** (`#0F0F0F`) typography. The interface feels calm, reliable, and immediately scannable across both mobile apps and desktop web, ensuring users can discover services, track live bookings, and manage their profile without visual clutter.

## Colors

The palette is strictly light-mode, anchored by pure white surfaces (`#FFFFFF`), soft neutral service tiles (`#F7F7F7`), and crisp hairline borders (`#E5E7EB`).

- **Primary (`#6E42E5`):** Signature Urban Company violet used for primary action buttons, active navigation underlines, help buttons, and trust badges.
- **Brand Black (`#0F0F0F`):** High-contrast ink for the UC wordmark, primary headings, and dark CTA pills.
- **Success (`#15803D`):** Used exclusively for live arrival ETAs (e.g., "In 25 mins", "32 mins") and positive verification indicators.
- **Warning (`#92400E` on `#FEF6E6`):** Warm amber surface and ink reserved for booking delay notices and "Delayed" status badges.
- **Error (`#B91C1C`):** Reserved exclusively for destructive actions such as Logout.

```yaml
colors:
  primary: "#6E42E5"
  on-primary: "#FFFFFF"
  primary-container: "#F3EFFD"
  on-primary-container: "#4A25AA"
  surface: "#FFFFFF"
  on-surface: "#0F0F0F"
  surface-container-low: "#F7F7F7"
  surface-container: "#EFEFEF"
  on-surface-variant: "#545454"
  outline: "#D1D5DB"
  outline-variant: "#E5E7EB"
  brand-black: "#0F0F0F"
  on-brand-black: "#FFFFFF"
  success: "#15803D"
  on-success: "#FFFFFF"
  success-container: "#DCFCE7"
  on-success-container: "#166534"
  warning: "#B45309"
  on-warning: "#FFFFFF"
  warning-container: "#FEF6E6"
  on-warning-container: "#78350F"
  warning-badge: "#FBE6C2"
  on-warning-badge: "#92400E"
  error: "#B91C1C"
  on-error: "#FFFFFF"
  promo-violet: "#7C4DFF"
  on-promo-violet: "#FFFFFF"
  promo-magenta: "#9D174D"
  on-promo-magenta: "#FFFFFF"
```

## Typography

A clean dual-sans strategy pairs **Plus Jakarta Sans** for crisp, geometric display and section headings with **Inter** for highly legible body copy, timestamps, and dense service lists. All numeric figures, phone numbers, prices, and appointment times use `tabular-nums` for vertical alignment.

```yaml
typography:
  display-lg:
    fontFamily: "Plus Jakarta Sans"
    fontSize: 36px
    fontWeight: 700
    lineHeight: 44px
    letterSpacing: -0.5px
  display-lg-mobile:
    fontFamily: "Plus Jakarta Sans"
    fontSize: 28px
    fontWeight: 700
    lineHeight: 34px
    letterSpacing: -0.25px
  headline-lg:
    fontFamily: "Plus Jakarta Sans"
    fontSize: 28px
    fontWeight: 700
    lineHeight: 36px
    letterSpacing: -0.3px
  headline-md:
    fontFamily: "Plus Jakarta Sans"
    fontSize: 22px
    fontWeight: 700
    lineHeight: 28px
    letterSpacing: -0.2px
  title-lg:
    fontFamily: "Plus Jakarta Sans"
    fontSize: 18px
    fontWeight: 600
    lineHeight: 24px
    letterSpacing: -0.1px
  title-md:
    fontFamily: "Inter"
    fontSize: 16px
    fontWeight: 600
    lineHeight: 22px
    letterSpacing: 0px
  body-lg:
    fontFamily: "Inter"
    fontSize: 15px
    fontWeight: 400
    lineHeight: 22px
    letterSpacing: 0px
  body-md:
    fontFamily: "Inter"
    fontSize: 14px
    fontWeight: 400
    lineHeight: 20px
    letterSpacing: 0px
  body-sm:
    fontFamily: "Inter"
    fontSize: 13px
    fontWeight: 400
    lineHeight: 18px
    letterSpacing: 0px
  label-lg:
    fontFamily: "Inter"
    fontSize: 14px
    fontWeight: 600
    lineHeight: 20px
    letterSpacing: 0px
  label-md:
    fontFamily: "Inter"
    fontSize: 12px
    fontWeight: 600
    lineHeight: 16px
    letterSpacing: 0.1px
  label-sm:
    fontFamily: "Inter"
    fontSize: 11px
    fontWeight: 600
    lineHeight: 14px
    letterSpacing: 0.2px
```

## Layout & Spacing

Desktop web screens use a **Fixed-Max-Width Grid** (max `1200px` centered for home discovery, `760px` centered single-column for focused Bookings and Profile views) with `24px` outer gutters. Mobile app screens use a **Fluid Grid** at `390px` viewport width with `16px` horizontal padding and a persistent bottom navigation bar (`64px` height). All spacing follows a strict `4px` / `8px` base rhythm.

```yaml
spacing:
  gutter-xs: 4px
  gutter-sm: 8px
  gutter-md: 16px
  gutter-lg: 24px
  gutter-xl: 32px
  section: 40px
  page-margin: 24px
```

## Elevation & Depth

Urban Company uses **Low-contrast outlines** as its primary depth strategy. Cards, service grids, appointment containers, and profile rows sit on `#FFFFFF` with `1px solid #E5E7EB` hairline borders and zero drop shadows. Service icon tiles use subtle tonal stepping (`#F7F7F7` on `#FFFFFF`). Only floating navigation docks and modal sheets use a soft ambient shadow (`0 8px 24px rgba(15, 15, 15, 0.08)`).

## Shapes

Corners are friendly and approachable without feeling overly bubbly. Cards and alert banners use `12px` (`md`) or `16px` (`lg`), interactive buttons and appointment slot chips use `8px` (`DEFAULT`), and status badges, search inputs, and icon buttons use `9999px` (`full`).

```yaml
rounded:
  sm: 4px
  DEFAULT: 8px
  md: 12px
  lg: 16px
  xl: 20px
  full: 9999px
```

## Motion & Micro-interaction

Motion is crisp, reassuring, and restrained. Button presses, tab switches, and slot selections respond immediately within `120ms`, while accordion expansions and bottom sheets settle smoothly over `220ms`. Nothing loops or bounces decoratively.

```yaml
motion:
  state-change:
    duration: 120ms
    delay: 0ms
    timingFunction: ease-out
  surface-enter:
    duration: 220ms
    delay: 0ms
    timingFunction: cubic-bezier(0.2, 0, 0, 1)
  surface-exit:
    duration: 150ms
    delay: 0ms
    timingFunction: cubic-bezier(0.3, 0, 1, 1)
```

## Voice & Content Strategy

- **Tone of voice:** Clear, reassuring, and service-oriented. Delay notices are empathetic and transparent ("We're sorry for the delay. Thank you for your patience and support.").
- **Capitalisation:** Sentence case across all headings, navigation items, buttons, and menu rows ("My bookings", "Wait until 3:30 PM", "Talk to a representative").
- **Terminology:** Use "Professional" for service providers, "My bookings" for orders, and "UC" for the home tab.
- **Numbers, dates, and units:** Use `12-hour` time with `AM`/`PM` ("3:00 PM", "3:30 PM"), `₹` currency without decimals for whole rupees ("₹50", "₹215"), and middle-dot separators ("Today, 13 December · 3:00 PM").

## Components

Component implementations live as individual HTML sticker sheet files in
`components/`. Each file contains the canonical, styled HTML components with
`<!-- COMPONENT: name -->` comment markers. Read each file before use.

- **Badge** → `@components/badge.html` — `badge-numeric`, `badge-dot`
- **Button** → `@components/button.html` — `button-primary`, `button-icon`, `button-with-icon`
- **Card** → `@components/card.html` — `card-elevated`, `card-action`, `card-interactive`, `card-interactive-2`
- **List** → `@components/list.html` — `list-single`, `list-two-line`, `list-leading-icon`, `list-trailing-action`, `list-interactive`, `list-interactive-2`
- **Tabs** → `@components/tabs.html` — `tabs-horizontal`, `tabs-with-icon`
