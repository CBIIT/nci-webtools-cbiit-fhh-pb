const assert = require("node:assert/strict");
const { before, test } = require("node:test");

let get_pedigree_notation;

before(async () => {
  ({ get_pedigree_notation } = await import("./fhh_vital_status.js"));
});

test("miscarriage uses a triangle without a slash even when marked deceased", () => {
  for (const deceased of [true, "01/01/2000"]) {
    assert.deepEqual(get_pedigree_notation({ life_status: "Miscarriage", deceased }), {
      triangle: true, slash: false, label: null,
    });
  }
});

test("abortion always shows a slashed triangle regardless of recorded sex", () => {
  for (const gender of ["Male", "Female", "Unknown"]) {
    assert.deepEqual(get_pedigree_notation({
      life_status: "Abortion", deceased: false, demographics: { gender },
    }), {
      triangle: true, slash: true, label: null,
    });
  }
});

test("stillbirth adds an SB label to the normal shape without changing slash behavior", () => {
  for (const deceased of [true, false]) {
    assert.deepEqual(get_pedigree_notation({ life_status: "Still born", deceased }), {
      triangle: false, slash: deceased, label: "SB",
    });
  }
});

test("other outcomes keep using the existing deceased state for the slash", () => {
  assert.deepEqual(get_pedigree_notation({ deceased: "01/01/2000" }), {
    triangle: false, slash: true, label: null,
  });
  assert.deepEqual(get_pedigree_notation({ life_status: "Live birth", deceased: false }), {
    triangle: false, slash: false, label: null,
  });
});
