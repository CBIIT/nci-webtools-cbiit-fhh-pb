export function get_deceased_state(person) {
  if (typeof person.deceased === "boolean") {
    return {
      isDeceased: person.deceased,
      deathDate: person.deathdate || "",
    };
  }

  if (person.deceased && typeof person.deceased === "string") {
    return {
      isDeceased: true,
      deathDate: person.deceased,
    };
  }

  return {
    isDeceased: false,
    deathDate: person.deathdate || "",
  };
}

export function get_pedigree_notation(person) {
  const miscarriage = person.life_status === "Miscarriage";
  const abortion = person.life_status === "Abortion";
  return {
    triangle: miscarriage || abortion,
    slash: abortion || (!miscarriage && get_deceased_state(person).isDeceased),
    label: person.life_status === "Still born" ? "SB" : null,
  };
}
