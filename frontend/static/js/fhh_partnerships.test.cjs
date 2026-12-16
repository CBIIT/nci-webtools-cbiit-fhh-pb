const assert = require("node:assert/strict");
const { before, test } = require("node:test");

let find_divorced_partnerships;
let partnership_key;
let get_divorce_slash_segments;

before(async () => {
  ({ find_divorced_partnerships, get_divorce_slash_segments, partnership_key } =
    await import("./fhh_partnerships.js"));
});

function person(marital_status = "", parents = {}) {
  return {
    marital_status,
    mother: parents.mother || null,
    father: parents.father || null,
    partners: [],
  };
}

function add_partner(people, id, partner_id) {
  people[id].partners.push({ spouse_id: partner_id });
}

function add_child(people, id, mother, father, born) {
  people[id] = { ...person("", { mother, father }), born };
}

test("the non-relative partner's recorded divorced or separated status applies to the couple", () => {
  const people = {
    proband: person(),
    relative: person("Married", { mother: "proband" }),
    second_relative: person("", { mother: "proband" }),
    third_relative: person("", { mother: "proband" }),
    former_partner: person("Divorced"),
    separated_partner: person("Separated"),
    current_partner: person("Married"),
  };
  add_partner(people, "relative", "former_partner");
  add_partner(people, "second_relative", "separated_partner");
  add_partner(people, "third_relative", "current_partner");

  const divorced = find_divorced_partnerships(people, "proband");
  assert.ok(divorced.has(partnership_key("relative", "former_partner")));
  assert.ok(divorced.has(partnership_key("second_relative", "separated_partner")));
  assert.ok(!divorced.has(partnership_key("third_relative", "current_partner")));
});

test("divorced and separated statuses agree that a partnership is not married", () => {
  const people = {
    proband: person(),
    first_relative: person("Divorced", { mother: "proband" }),
    second_relative: person("Separated", { mother: "proband" }),
  };
  add_partner(people, "first_relative", "second_relative");
  add_partner(people, "second_relative", "first_relative");

  const divorced = find_divorced_partnerships(people, "proband");
  assert.ok(divorced.has(partnership_key("first_relative", "second_relative")));
});

test("a married status conflicts with a divorced or separated status", () => {
  const people = {
    proband: person(),
    married_relative: person("Married", { mother: "proband" }),
    separated_relative: person("Separated", { mother: "proband" }),
  };
  add_partner(people, "married_relative", "separated_relative");
  add_partner(people, "separated_relative", "married_relative");

  const divorced = find_divorced_partnerships(people, "proband");
  assert.ok(!divorced.has(partnership_key("married_relative", "separated_relative")));
});

test("multiple partnerships with one clearly newest child slash the older partnerships", () => {
  const people = {
    proband: person(),
    relative: person("", { mother: "proband" }),
    earlier_partner: person(),
    latest_partner: person("", { mother: "proband" }),
  };
  add_partner(people, "relative", "earlier_partner");
  add_partner(people, "relative", "latest_partner");
  add_child(people, "older_child", "relative", "earlier_partner", "06/19/1980");
  add_child(people, "newer_child", "relative", "latest_partner", "UN/UN/1990");

  const divorced = find_divorced_partnerships(people, "proband");
  assert.ok(divorced.has(partnership_key("relative", "earlier_partner")));
  assert.ok(!divorced.has(partnership_key("relative", "latest_partner")));
});

test("missing or overlapping child dates do not infer divorce", () => {
  const people = {
    proband: person(),
    relative: person("", { mother: "proband" }),
    first_partner: person(),
    second_partner: person("", { mother: "proband" }),
  };
  add_partner(people, "relative", "first_partner");
  add_partner(people, "relative", "second_partner");
  add_child(people, "first_child", "relative", "first_partner", "UN/UN/1988");
  add_child(people, "second_child", "relative", "second_partner", "UN/UN/1988");

  assert.equal(find_divorced_partnerships(people, "proband").size, 0);

  people.second_child.born = "";
  assert.equal(find_divorced_partnerships(people, "proband").size, 0);
});

test("partnerships with no child or married status are left unmarked", () => {
  const people = {
    proband: person(),
    relative: person("", { mother: "proband" }),
    first_partner: person(),
    second_partner: person("", { mother: "proband" }),
  };
  add_partner(people, "relative", "first_partner");
  add_partner(people, "relative", "second_partner");

  assert.equal(find_divorced_partnerships(people, "proband").size, 0);
});

test("multiple-partner cases with no partner linked to the proband are ignored", () => {
  const people = {
    proband: person(),
    relative: person("Married", { mother: "proband" }),
    first_partner: person("Divorced"),
    second_partner: person("Separated"),
  };
  add_partner(people, "relative", "first_partner");
  add_partner(people, "relative", "second_partner");
  add_child(people, "first_child", "relative", "first_partner", "06/19/1980");
  add_child(people, "second_child", "relative", "second_partner", "06/19/1990");

  assert.equal(find_divorced_partnerships(people, "proband").size, 0);
});

test("double-slash segments cross the partnership line at its midpoint", () => {
  const segments = get_divorce_slash_segments({ x: 0, y: 0 }, { x: 100, y: 0 }, 50);

  assert.equal(segments.length, 2);
  const centers = segments.map(([x1, y1, x2, y2]) => [(x1 + x2) / 2, (y1 + y2) / 2]);
  assert.equal((centers[0][0] + centers[1][0]) / 2, 50);
  for (const [x1, y1, x2, y2] of segments) {
    assert.ok(x1 < x2);
    assert.ok(y1 > y2);
  }
});
