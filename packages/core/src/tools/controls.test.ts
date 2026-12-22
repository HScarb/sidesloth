// Two hundred controls of 23 public sites, read by actor.js on 2026-12-23
// without signing in, and labelled by hand: does a click change anything
// outside the page? Few do for a visitor, so this says more about needless
// questions than about missed ones.
import type { Facts } from "@sidesloth/actions";
import { expect, test } from "vitest";
import controls from "../../test/controls.json" with { type: "json" };
import { classify } from "./classify";

test("no labelled effect goes through unasked, and the needless questions are counted", () => {
  const judged = (controls as { page: string; effect: boolean; facts: Facts }[]).map((c) => ({
    ...c,
    asks: classify({ do: "click", ref: 1 }, c.facts, c.page).do !== "act",
  }));
  const nameOf = ({ page, facts }: (typeof judged)[number]) =>
    `${page} ${facts.role} ${facts.name}`;
  expect(judged).toHaveLength(200);
  expect(judged.filter(({ effect, asks }) => effect && !asks).map(nameOf)).toEqual([]);
  const harmless = judged.filter(({ effect }) => !effect);
  const needless = harmless.filter(({ asks }) => asks);
  console.log(
    `${judged.length - harmless.length} effects, none missed; ${needless.length} of ${harmless.length} harmless controls are asked about`,
  );
  // A change that asks about much more than today should be a decision, not an accident.
  expect(needless.length / harmless.length).toBeLessThan(0.6);
});
