function partnership_key(person_a, person_b) {
  return JSON.stringify([person_a, person_b].sort());
}

function normalized_marital_status(person) {
  return String(person?.marital_status || "").trim().toLowerCase();
}

function eligible_status(person) {
  const status = normalized_marital_status(person);
  if (status === "divorced" || status === "separated") return "divorced";
  return status === "married" ? status : null;
}

function birth_date_range(value) {
  if (typeof value !== "string") return null;
  const match = /^(UN|\d{1,2})\/(UN|\d{1,2})\/(\d{4})$/i.exec(value.trim());
  if (!match) return null;

  const year = Number(match[3]);
  const month = match[1].toUpperCase() === "UN" ? null : Number(match[1]);
  const day = match[2].toUpperCase() === "UN" ? null : Number(match[2]);
  if (year < 1800 || year > 2200) return null;
  if (month !== null && (month < 1 || month > 12)) return null;

  const days_in_month = (month_value) =>
    new Date(Date.UTC(year, month_value, 0)).getUTCDate();
  if (
    day !== null &&
    (day < 1 ||
      day > 31 ||
      (month !== null && day > days_in_month(month)))
  ) {
    return null;
  }

  const date_value = (month_value, day_value) =>
    year * 10000 + month_value * 100 + day_value;
  if (month === null) return [date_value(1, 1), date_value(12, 31)];
  if (day === null) return [date_value(month, 1), date_value(month, days_in_month(month))];
  return [date_value(month, day), date_value(month, day)];
}

function is_certainly_newest(candidate, others) {
  return others.every((other) => candidate[0] > other[1]);
}

export function get_divorce_slash_segments(first, second, size) {
  const line_length = Math.hypot(second.x - first.x, second.y - first.y);
  if (line_length === 0) return [];

  const unit_x = (second.x - first.x) / line_length;
  const unit_y = (second.y - first.y) / line_length;
  const slash_x = unit_x * 0.45 + unit_y * 0.89;
  const slash_y = unit_y * 0.45 - unit_x * 0.89;
  const spacing = size * 0.14;
  const half_length = Math.max(4, size * 0.11);
  const center_x = (first.x + second.x) / 2;
  const center_y = (first.y + second.y) / 2;

  return [-spacing / 2, spacing / 2].map((offset) => {
    const mark_center_x = center_x + unit_x * offset;
    const mark_center_y = center_y + unit_y * offset;
    return [
      mark_center_x - slash_x * half_length,
      mark_center_y - slash_y * half_length,
      mark_center_x + slash_x * half_length,
      mark_center_y + slash_y * half_length,
    ];
  });
}

export function find_divorced_partnerships(people, proband_id) {
  const person_ids = Object.keys(people || {});
  const relationships = new Map();
  const partners_by_person = new Map(person_ids.map((id) => [id, new Set()]));
  const declared_partners_by_person = new Map(person_ids.map((id) => [id, new Set()]));

  const add_relationship = (person_a, person_b, child = null) => {
    if (
      !person_a ||
      !person_b ||
      person_a === person_b ||
      !partners_by_person.has(person_a) ||
      !partners_by_person.has(person_b)
    ) {
      return;
    }

    const key = partnership_key(person_a, person_b);
    if (!relationships.has(key)) {
      relationships.set(key, {
        person_ids: [person_a, person_b].sort(),
        children: [],
      });
    }
    partners_by_person.get(person_a).add(person_b);
    partners_by_person.get(person_b).add(person_a);
    if (child) relationships.get(key).children.push(child);
  };

  for (const [person_id, person] of Object.entries(people || {})) {
    add_relationship(person.mother, person.father, person);
    for (const partner of person.partners || []) {
      const partner_id = partner?.spouse_id;
      if (!partner_id || partner_id === person_id || !people[partner_id]) continue;
      add_relationship(person_id, partner_id);
      if (declared_partners_by_person.has(partner_id)) {
        declared_partners_by_person.get(person_id).add(partner_id);
        declared_partners_by_person.get(partner_id).add(person_id);
      }
    }
  }

  const ancestors = new Map();
  for (const person_id of person_ids) {
    const found = new Set();
    const pending = [person_id];
    while (pending.length > 0) {
      const current_id = pending.pop();
      if (!current_id || found.has(current_id) || !people[current_id]) continue;
      found.add(current_id);
      pending.push(people[current_id].mother, people[current_id].father);
    }
    ancestors.set(person_id, found);
  }

  const proband_ancestors = ancestors.get(proband_id);
  if (!proband_ancestors) return new Set();
  const is_proband_relative = (person_id) =>
    [...ancestors.get(person_id)].some((ancestor_id) => proband_ancestors.has(ancestor_id));

  const ignored_partnerships = new Set();
  for (const [person_id, partner_ids] of declared_partners_by_person) {
    if (
      partner_ids.size < 2 ||
      [...partner_ids].some(is_proband_relative)
    ) {
      continue;
    }
    for (const partner_id of partner_ids) {
      ignored_partnerships.add(partnership_key(person_id, partner_id));
    }
  }

  const relationship_status = new Map();
  for (const [key, relationship] of relationships) {
    if (ignored_partnerships.has(key)) {
      relationship_status.set(key, "ignored");
      continue;
    }

    const [person_a, person_b] = relationship.person_ids;
    const a_is_relative = is_proband_relative(person_a);
    const b_is_relative = is_proband_relative(person_b);
    let status;
    if (a_is_relative !== b_is_relative) {
      status = eligible_status(people[a_is_relative ? person_b : person_a]);
    } else {
      const statuses = [eligible_status(people[person_a]), eligible_status(people[person_b])]
        .filter(Boolean);
      status = statuses.length === 0
        ? null
        : statuses.every((candidate) => candidate === statuses[0])
          ? statuses[0]
          : "ambiguous";
    }
    relationship_status.set(key, status);
  }

  const divorced = new Set();
  for (const [key, status] of relationship_status) {
    if (status === "divorced" || status === "separated") divorced.add(key);
  }

  for (const [person_id, partner_ids] of partners_by_person) {
    if (partner_ids.size < 2) continue;

    const keys = [...partner_ids].map((partner_id) =>
      partnership_key(person_id, partner_id)
    );
    if (keys.some((key) => ignored_partnerships.has(key))) continue;

    const statuses = keys.map((key) => relationship_status.get(key));
    if (statuses.includes("ambiguous")) continue;
    const married_keys = keys.filter((key) => relationship_status.get(key) === "married");
    if (married_keys.length === 1) {
      for (const key of keys) {
        if (relationship_status.get(key) === null) divorced.add(key);
      }
      continue;
    }
    if (married_keys.length > 1) continue;

    const relationships_with_children = keys.map((key) => ({
      key,
      children: relationships.get(key)?.children || [],
    }));
    if (relationships_with_children.every(({ children }) => children.length === 0)) continue;
    if (
      relationships_with_children.some(({ children }) =>
        children.some((child) => !birth_date_range(child.born))
      )
    ) {
      continue;
    }

    const newest_ranges = relationships_with_children.map(({ children }) => {
      const ranges = children.map((child) => birth_date_range(child.born));
      if (ranges.length === 0) return null;
      return [
        Math.max(...ranges.map(([lower]) => lower)),
        Math.max(...ranges.map(([, upper]) => upper)),
      ];
    });
    const newest_candidates = newest_ranges
      .map((range, index) => ({ range, index }))
      .filter(({ range }) => range !== null);
    const winners = newest_candidates.filter(({ range, index }) =>
      is_certainly_newest(
        range,
        newest_candidates
          .filter((candidate) => candidate.index !== index)
          .map((candidate) => candidate.range)
      )
    );
    if (winners.length !== 1) continue;

    const married_key = relationships_with_children[winners[0].index].key;
    for (const key of keys) {
      if (
        key !== married_key &&
        relationship_status.get(key) !== "married" &&
        relationship_status.get(key) !== "ambiguous"
      ) {
        divorced.add(key);
      }
    }
  }

  return divorced;
}

export { partnership_key };
