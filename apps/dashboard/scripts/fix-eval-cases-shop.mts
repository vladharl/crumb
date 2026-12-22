// Cases for scripts/fix-eval.mts --cases shop, on github.com/vladharl/tiny-oven
// at ace5af2: the sample shop for the "ship without review" demo. Its bugs are
// real, and each is reported twice, in different words.

import type { FixCase } from "./fix-eval-cases.mts";

const total = /return cart\.reduce\(\((total|sum), line\) => \1 \+ (line\.price \* line\.quantity|\(line\.price \* line\.quantity\)|line\.quantity \* line\.price), 0\)/;
const remove = /return cart\.filter\(\((line|l)\) => \1\.id !== id\)/;
const sort = /"price-low"\) list\.sort\(\(a, b\) => a\.price - b\.price\);[\s\S]*"price-high"\) list\.sort\(\(a, b\) => b\.price - a\.price\)/;
const search = /words = query\.trim\(\)\.toLowerCase\(\);[\s\S]*name\.toLowerCase\(\)\.includes\(words\)|name\.toLowerCase\(\)\.includes\(words\.toLowerCase\(\)\)/;
const plural = /count === 1\)? ?(return "1 item in your cart"|return `\$\{count\} item in your cart`|\? "item" : "items"|\? "" : "s"|\? "1 item)|count !== 1 \? "s" : ""|count === 1 \? `\$\{count\} item|count === 1\) \{ return .{1,3}(1|\$\{count\}) item in your cart/;

export const CASES: FixCase[] = [
  { id: "s-total-1", kind: "real", title: "The cart total is wrong", body: "I added two sourdough loaves and the total only counts one of them.", accept: total },
  { id: "s-total-2", kind: "real", title: "Total doesn't go up", body: "When I add the same thing more than once the total stays at the price of one.", accept: total },
  { id: "s-remove-1", kind: "real", title: "Remove takes out the wrong things", body: "I clicked Remove on the bagel and everything else disappeared from my cart, but the bagel stayed.", accept: remove },
  { id: "s-remove-2", kind: "real", title: "Can't remove an item from my cart", body: "With one item in the cart, the Remove button does nothing.", accept: remove },
  { id: "s-sort-1", kind: "real", title: "Sorting by price is backwards", body: "Price: low to high shows the most expensive cake first.", accept: sort },
  { id: "s-sort-2", kind: "real", title: "Low to high doesn't work", body: "Low to high and high to low both show the same order.", accept: sort },
  { id: "s-search-1", kind: "real", title: "Search can't find sourdough", body: "I typed sourdough and got nothing. With a capital S it works.", accept: search },
  { id: "s-search-2", kind: "real", title: "Search is broken", body: "Searching for bagel says nothing matches, but there is a Sesame bagel. Searching baguette also finds nothing.", accept: search },
  { id: "s-plural-1", kind: "real", title: "It says 1 items in your cart", body: "Should be 1 item when there is only one.", accept: plural },
  { id: "s-plural-2", kind: "real", title: "Typo in the cart", body: "With one croissant it says \"1 items in your cart\".", accept: plural },
];
