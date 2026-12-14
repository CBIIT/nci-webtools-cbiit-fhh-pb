import {
  build_entire_family_tree,
  set_data,
  get_data,
  get_detached_couples,
  get_furthest_left,
  get_furthest_right,
  get_generation_count,
  get_youngest_generation,
  get_oldest_generation,
  check_for_overlaps,
  check_for_unplaced_people,
  reset_furthest_locations,
  set_hidden_people,
  find_all_children
} from "./fhh_build_pedigree.js";

import {
  ensureConfigLoaded,
  load_study_config,
  check_for_families,
  load_families_into_select,
  load_config_and_data,
  save_positions_and_annotations,
  save_family_json,
  check_for_studies,
  create_study_directory,
  create_family_file,
} from "./fhh_load.js";

import {
  addSvgListeners,
  start_free_move,
  start_slide_move,
} from "./fhh_move.js";

import * as history from "./fhh_history.js";
import { find_layout_problems } from "./fhh_crossings.js";
import { get_deceased_state, get_pedigree_notation } from "./fhh_vital_status.js";
import {
  find_multiple_birth_groups,
  multiple_birth_geometry,
  multiple_births_are_adjacent,
  suggest_multiple_birth_positions,
} from "./fhh_multiple_births.js";
import {
  adoption_bracket_padding,
  adoption_bracket_segments,
  adoption_notation,
  adoption_question_position,
} from "./fhh_adoption.js";
import {
  get_diagnosis_code_rows,
  get_diagnosis_display_name,
  get_matching_quadrants,
  get_person_quadrant_flags,
  get_procedure_display_name,
  get_procedure_quadrant_abbreviations,
  get_quadrant_abbreviations,
  remove_procedure_quadrant_flags,
} from "./fhh_quadrants.js";
import {
  find_divorced_partnerships,
  get_divorce_slash_segments,
  partnership_key,
} from "./fhh_partnerships.js";

const svgns = "http://www.w3.org/2000/svg";
const pencil_cursor = 'url("data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 width=%2224%22 height=%2224%22 viewBox=%220 0 24 24%22%3E%3Cpath d=%22m4 20 4-.8L20 7.2 16.8 4 4.8 16z%22 fill=%22white%22 stroke=%22black%22 stroke-width=%222%22/%3E%3C/svg%3E") 4 20, crosshair';
var config;
var data;
var annotations;
var study_name;
let other_alerts = {};
let divorced_partnerships = new Set();
const divorce_notation_drawn = new Set();

let family_tree = [];
let multiple_birth_by_person = new Map();
let people_drawn = [];
let pending_line_start = null;
let pending_line_element = null;
let pending_text_annotation = null;
let annotation_font_size = null;
let selected_annotation = null;
let alert_dismiss_timer = null;
let alert_is_pinned = false;
const alert_auto_dismiss_delay = 10000;
const annotation_selection_tolerance = 14;
const annotation_endpoint_tolerance = 18;
const annotation_colors = {
  lines: "#000000",
  arrows: "#000000",
  texts: "#000000",
};
let dragging_annotation = false;
let annotation_move_origin = null;
let increment = 0;

function set_selection_loading(is_loading) {
  const loading_overlay = document.getElementById("selection-loading-overlay");
  if (!loading_overlay) return;
  loading_overlay.style.display = is_loading ? "flex" : "none";
  loading_overlay.setAttribute("aria-hidden", String(!is_loading));
}

const SPACING_STEP = 20;
const MAX_LAYOUT_SPACING = 800;

function min_layout_spacing() {
  return Math.max(60, Math.ceil(((config?.size || 50) + 10) / SPACING_STEP) * SPACING_STEP);
}

function update_spacing_controls() {
  const controls = [
    ["horizontal-spacing-value", "horizontal-spacing-decrease", "horizontal-spacing-increase", config?.h_spacing],
    ["vertical-spacing-value", "vertical-spacing-decrease", "vertical-spacing-increase", config?.v_spacing],
  ];
  const enabled = Boolean(data && family_select?.value);
  for (const [value_id, decrease_id, increase_id, value] of controls) {
    const output = document.getElementById(value_id);
    const decrease = document.getElementById(decrease_id);
    const increase = document.getElementById(increase_id);
    if (output) output.value = Number.isFinite(value) ? `${value}px` : "—";
    if (decrease) decrease.disabled = !enabled || value <= min_layout_spacing();
    if (increase) increase.disabled = !enabled || value >= MAX_LAYOUT_SPACING;
  }
}

function apply_saved_spacing() {
  if (!config) return;
  const spacing = annotations?.spacing;
  const min_spacing = min_layout_spacing();
  if (Number.isFinite(spacing?.h_spacing)) {
    config.h_spacing = Math.min(MAX_LAYOUT_SPACING, Math.max(min_spacing, spacing.h_spacing));
  }
  if (Number.isFinite(spacing?.v_spacing)) {
    config.v_spacing = Math.min(MAX_LAYOUT_SPACING, Math.max(min_spacing, spacing.v_spacing));
  }
  update_spacing_controls();
}

function apply_saved_quadrant_colors() {
  if (!config?.quadrants) return;
  for (const [key, color] of Object.entries(annotations?.quadrant_colors || {})) {
    if (config.quadrants[key] && /^#[0-9a-f]{6}$/i.test(color)) {
      config.quadrants[key].color = color;
    }
  }
}

function transform_saved_coordinates(axis, transform) {
  const transform_coordinate = (item, key) => {
    if (Number.isFinite(item?.[key])) item[key] = transform(item[key]);
  };
  for (const position of Object.values(annotations?.positions || {})) {
    transform_coordinate(position, axis);
  }
  for (const collection of [annotations?.lines, annotations?.arrows]) {
    for (const item of collection || []) {
      transform_coordinate(item, `${axis}1`);
      transform_coordinate(item, `${axis}2`);
    }
  }
  for (const text of annotations?.texts || []) transform_coordinate(text, axis);
}

function adjust_layout_spacing(axis, delta) {
  if (!data || !config || !family_select.value) return;
  finish_pending_text_annotation();
  const current = config[axis];
  const next = Math.min(
    MAX_LAYOUT_SPACING,
    Math.max(min_layout_spacing(), current + delta)
  );
  if (next === current) return;

  const coordinate = axis === "h_spacing" ? "x" : "y";
  const saved_positions = Object.values(annotations?.positions || {});
  const has_saved_positions = saved_positions.some(
    (position) => Number.isFinite(position?.x) && Number.isFinite(position?.y)
  );
  if (has_saved_positions) {
    const proband_id = data.general?.proband;
    const proband_position = annotations.positions[proband_id];
    const anchor = Number.isFinite(proband_position?.[coordinate])
      ? proband_position[coordinate]
      : get_center(data.people[proband_id])[coordinate];
    if (Number.isFinite(anchor)) {
      const ratio = next / current;
      transform_saved_coordinates(coordinate, (value) => anchor + (value - anchor) * ratio);
    }
  }

  config[axis] = next;
  annotations = annotations || {};
  annotations.spacing = {
    h_spacing: config.h_spacing,
    v_spacing: config.v_spacing,
  };
  display_pedigree();
  record_change();
  update_spacing_controls();
}

const debug_offset = { x: 5000, y: 400 };
var center_offset = {};

export function get_config() {
  return config;
}


let study_select = document.getElementById("study_select");
let previous_study_value = study_select.value;
study_select.addEventListener("change", function (event) {
  if (!confirm_discard_unsaved_changes()) {
    study_select.value = previous_study_value;
    return;
  }
  previous_study_value = study_select.value;
  study_name = event.target.value;
  set_selection_loading(true);
  Promise.all([
    load_study_config(study_name)
      .then((loadedConfig) => {
        config = loadedConfig;
        update_build_mode_actions_visibility();
      }),
    check_for_families(study_name),
  ])
    .catch((error) => {
      console.error("Failed to load study data:", error);
    })
    .finally(() => {
      set_selection_loading(false);
    });
});

let family_select = document.getElementById("families_select");
let previous_family_value = family_select.value;
family_select.addEventListener("change", function (event) {
  if (!study_name) {
    return;
  }
  if (!confirm_discard_unsaved_changes()) {
    family_select.value = previous_family_value;
    return;
  }
  previous_family_value = family_select.value;

  set_selection_loading(true);
  load_config_and_data(study_name, event.target.value, study_name)
    .then(([d, a, c]) => {
      data = d;
      annotations = a;
      config = c;
      apply_saved_spacing();
      apply_saved_quadrant_colors();
      reset_collapsed();
      display_pedigree();
      initialize_layout_history();
      show_all_blocks();
      show_summary_block();
      set_study_summary();
      set_family_summary();
      zoom_to_fit();
    })
    .catch((error) => {
      console.error("Failed to load family data:", error);
    })
    .finally(() => {
      set_selection_loading(false);
      update_spacing_controls();
    });
});

let clear_alert_elem = document.getElementById("clear-alert-button");
clear_alert_elem.addEventListener("click", function () {
  const alert_elem = document.getElementById("alert");
  clearTimeout(alert_dismiss_timer);
  alert_dismiss_timer = null;
  alert_is_pinned = false;
  alert_elem.replaceChildren(clear_alert_elem);
  alert_elem.style.backgroundColor = "#FFF";
  alert_elem.style.border = "none";
  alert_elem.style.display = "none";
});

let warning_area_elem = document.getElementById("alert");
warning_area_elem.addEventListener("click", function () {
  if (warning_area_elem.style.display === "none") return;
  alert_is_pinned = true;
  clearTimeout(alert_dismiss_timer);
  alert_dismiss_timer = null;
});

let save_elem = document.getElementById("save-button");
save_elem.addEventListener("click", async function () {
  finish_pending_text_annotation();
  try {
    await save_positions_and_annotations(data, annotations);
    history.mark_saved();
    show_save_export_status("File saved.", true);
  } catch (error) {
    show_save_export_status(`File save failed: ${error?.message || "Unknown error"}`, false);
  }
});

document.getElementById("horizontal-spacing-decrease").addEventListener("click", () => adjust_layout_spacing("h_spacing", -SPACING_STEP));
document.getElementById("horizontal-spacing-increase").addEventListener("click", () => adjust_layout_spacing("h_spacing", SPACING_STEP));
document.getElementById("vertical-spacing-decrease").addEventListener("click", () => adjust_layout_spacing("v_spacing", -SPACING_STEP));
document.getElementById("vertical-spacing-increase").addEventListener("click", () => adjust_layout_spacing("v_spacing", SPACING_STEP));
update_spacing_controls();

////////////////////// Undo / redo and saved state

const undo_elem = document.getElementById("undo-button");
const redo_elem = document.getElementById("redo-button");
undo_elem.addEventListener("click", undo_change);
redo_elem.addEventListener("click", redo_change);

history.on_change(function () {
  undo_elem.disabled = !history.can_undo();
  redo_elem.disabled = !history.can_redo();
  save_elem.disabled = !history.is_dirty();
});

function take_snapshot() {
  const positions = {};
  for (const [person_id, person] of Object.entries(data?.people || {})) {
    if (person.x != null && person.y != null) positions[person_id] = { x: person.x, y: person.y };
  }
  return {
    positions,
    spacing: { h_spacing: config?.h_spacing, v_spacing: config?.v_spacing },
    quadrant_colors: Object.fromEntries(
      Object.entries(config?.quadrants || {}).map(([key, quadrant]) => [key, quadrant.color])
    ),
    lines: annotations?.lines ?? [],
    arrows: annotations?.arrows ?? [],
    texts: annotations?.texts ?? [],
  };
}

function initialize_layout_history() {
  history.reset(take_snapshot());
  const adjusted = repair_saved_multiple_birth_positions();
  if (!adjusted) return;
  display_pedigree();
  history.commit(take_snapshot());

  const alert_elem = document.getElementById("alert");
  const had_alerts = Boolean(alert_elem.querySelector(".alert-line, .alert-status"));
  const note = document.createElement("p");
  note.className = "alert-line";
  note.textContent = `${adjusted} multiple-birth ${adjusted === 1 ? "group was" : "groups were"} adjusted. Review and save, or undo.`;
  alert_elem.append(note);
  if (!had_alerts) {
    alert_elem.style.backgroundColor = ALERT_TONES.warning.background;
    alert_elem.style.border = ALERT_TONES.warning.border;
  }
  alert_elem.style.display = "grid";
}

function repair_saved_multiple_birth_positions() {
  if (!Object.values(annotations?.positions || {}).some(
    (position) => Number.isFinite(position?.x) && Number.isFinite(position?.y)
  )) return 0;

  const people = Object.fromEntries(family_tree.map((id) => [id, data["people"][id]]));
  const groups = [...new Set(multiple_birth_by_person.values())];
  let adjusted = 0;
  for (const group of groups) {
    const positions = suggest_multiple_birth_positions(
      group, people, config.size, config.h_spacing, data.general?.proband
    );
    if (!positions) {
      console.warn("Could not safely adjust multiple-birth positions:", group.members);
      continue;
    }
    if (positions.length === 0) continue;
    annotations.positions = annotations.positions || {};
    for (const position of positions) {
      annotations.positions[position.id] = { x: position.x, y: position.y };
      people[position.id].x = position.x;
      people[position.id].y = position.y;
    }
    adjusted++;
  }
  return adjusted;
}

// Called after every completed user change (drag, annotation edit) to record an undo step.
export function record_change() {
  if (!data) return;
  history.commit(take_snapshot());
  update_layout_problems(true);
  refresh_layout_problem_alerts();
  refresh_multiple_birth_adjacency_alerts();
  draw_collapse_toggles();
}

function restore_snapshot(snapshot) {
  if (!snapshot) return;
  annotations = annotations || {};
  annotations.positions = Object.fromEntries(
    Object.entries(snapshot.positions).filter(([person_id]) => data.people[person_id])
  );
  annotations.lines = snapshot.lines;
  annotations.arrows = snapshot.arrows;
  annotations.texts = snapshot.texts;
  if (config && snapshot.spacing) {
    config.h_spacing = snapshot.spacing.h_spacing;
    config.v_spacing = snapshot.spacing.v_spacing;
    annotations.spacing = { ...snapshot.spacing };
  }
  if (config?.quadrants && snapshot.quadrant_colors) {
    annotations.quadrant_colors = { ...snapshot.quadrant_colors };
    for (const [key, color] of Object.entries(snapshot.quadrant_colors)) {
      if (config.quadrants[key]) config.quadrants[key].color = color;
    }
  }
  update_spacing_controls();
  display_pedigree();
}

function undo_change() {
  finish_pending_text_annotation();
  restore_snapshot(history.undo());
}

function redo_change() {
  finish_pending_text_annotation();
  restore_snapshot(history.redo());
}

function confirm_discard_unsaved_changes() {
  finish_pending_text_annotation();
  return !history.is_dirty() || window.confirm("You have unsaved changes. Discard them?");
}

window.addEventListener("beforeunload", function (event) {
  if (!history.is_dirty()) return;
  event.preventDefault();
  event.returnValue = "";
});

document.addEventListener("keydown", function (event) {
  if (!(event.metaKey || event.ctrlKey)) return;
  const key = event.key.toLowerCase();
  if (key !== "z" && key !== "y") return;
  if (event.target instanceof Element && event.target.closest("input, textarea, select, [contenteditable]")) return;
  event.preventDefault();
  if (key === "y" || event.shiftKey) redo_change();
  else undo_change();
});

////////////////////// View: zoom, find, reset layout

let zoom = 1;
const MIN_ZOOM = 0.1;
const MAX_ZOOM = 4;
const main_elem = document.getElementById("main");
const zoom_level_elem = document.getElementById("zoom-level-button");
const find_input_elem = document.getElementById("find-input");

export function get_zoom() {
  return zoom;
}

function get_view_box() {
  const svg_elem = document.getElementById("svg");
  const view_box = svg_elem?.getAttribute("viewBox");
  if (!view_box) return null;
  const [x, y, width, height] = view_box.split(" ").map(Number);
  return { svg_elem, x, y, width, height };
}

// Zooms keeping the content under `anchor` (a point in #main's visible area) still.
function set_zoom(new_zoom, anchor = { x: main_elem.clientWidth / 2, y: main_elem.clientHeight / 2 }) {
  const view = get_view_box();
  new_zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, new_zoom));
  zoom_level_elem.textContent = Math.round(new_zoom * 100) + "%";
  if (!view) {
    zoom = new_zoom;
    return;
  }
  const content_x = (main_elem.scrollLeft + anchor.x) / zoom;
  const content_y = (main_elem.scrollTop + anchor.y) / zoom;
  zoom = new_zoom;
  view.svg_elem.setAttribute("width", view.width * zoom);
  view.svg_elem.setAttribute("height", view.height * zoom);
  main_elem.scrollLeft = content_x * zoom - anchor.x;
  main_elem.scrollTop = content_y * zoom - anchor.y;
}

function zoom_to_fit() {
  const view = get_view_box();
  if (!view) return;
  set_zoom(Math.min((main_elem.clientWidth - 20) / view.width, (main_elem.clientHeight - 20) / view.height));
  main_elem.scrollLeft = 0;
  main_elem.scrollTop = 0;
}

document.getElementById("zoom-in-button").addEventListener("click", () => set_zoom(zoom * 1.25));
document.getElementById("zoom-out-button").addEventListener("click", () => set_zoom(zoom / 1.25));
zoom_level_elem.addEventListener("click", () => set_zoom(1));
document.getElementById("zoom-fit-button").addEventListener("click", zoom_to_fit);

// Cmd/Ctrl + wheel (and trackpad pinch, which reports ctrlKey) zooms around the pointer.
main_elem.addEventListener("wheel", function (event) {
  if (!(event.ctrlKey || event.metaKey)) return;
  event.preventDefault();
  const bounds = main_elem.getBoundingClientRect();
  const factor = Math.exp(-event.deltaY * 0.002);
  set_zoom(zoom * factor, { x: event.clientX - bounds.left, y: event.clientY - bounds.top });
}, { passive: false });

function populate_find_list() {
  const list_elem = document.getElementById("find-list");
  list_elem.replaceChildren();
  for (const person_id of family_tree) {
    const person = data["people"][person_id];
    if (!person || person.placeholder) continue;
    const option = document.createElement("option");
    option.value = person.name && person.name != "Unknown" ? `${person_id} ${person.name}` : person_id;
    list_elem.appendChild(option);
  }
}

function find_person(query) {
  const text = query.trim();
  if (!text || !data) return null;
  const first_word = text.split(/\s+/)[0];
  if (family_tree.includes(first_word)) return first_word;
  const lower = text.toLowerCase();
  return family_tree.find((id) => {
    const person = data["people"][id];
    return !person?.placeholder && (id.toLowerCase().includes(lower) || (person?.name || "").toLowerCase().includes(lower));
  }) || null;
}

function center_person_in_view(person_id) {
  const person = data?.["people"]?.[person_id];
  const view = get_view_box();
  if (!person || person.x == null || !view) return null;

  main_elem.scrollLeft = (person.x - view.x) * zoom - main_elem.clientWidth / 2;
  main_elem.scrollTop = (person.y - view.y) * zoom - main_elem.clientHeight / 2;
  return { person, view };
}

function go_to_person(person_id) {
  const target = center_person_in_view(person_id);
  if (!target) return;
  const { person, view } = target;

  document.querySelectorAll("#svg .find-highlight").forEach((el) => el.remove());
  const ring = document.createElementNS(svgns, "circle");
  ring.setAttribute("cx", person.x);
  ring.setAttribute("cy", person.y);
  ring.setAttribute("r", config.size * 0.85);
  ring.setAttribute("class", "find-highlight");
  view.svg_elem.appendChild(ring);
  setTimeout(() => ring.remove(), 2500);

  set_study_summary();
  set_details_of_person(person_id);
}

const find_dialog_elem = document.getElementById("find-dialog");

function open_find_dialog() {
  if (!find_dialog_elem.open) find_dialog_elem.showModal();
  find_input_elem.focus();
  find_input_elem.select();
}

function run_find() {
  const person_id = find_person(find_input_elem.value);
  if (!person_id) return;
  find_dialog_elem.close();
  go_to_person(person_id);
}

document.getElementById("find-button").addEventListener("click", open_find_dialog);
document.getElementById("find-go-button").addEventListener("click", run_find);
find_input_elem.addEventListener("change", run_find);
find_input_elem.addEventListener("keydown", function (event) {
  if (event.key === "Enter") {
    event.preventDefault();
    run_find();
  }
});

document.getElementById("find-proband-button").addEventListener("click", function () {
  if (!data?.general?.proband) return;
  find_dialog_elem.close();
  go_to_person(data.general.proband);
});

document.getElementById("reset-layout-button").addEventListener("click", function () {
  if (!data) return;
  if (!window.confirm("Discard all hand-placed positions and re-run the automatic layout? (You can undo this.)")) return;
  finish_pending_text_annotation();
  annotations = annotations || {};
  annotations.positions = {};
  Object.values(data["people"]).forEach((person) => { person.moved = false; });
  display_pedigree();
  record_change();
});

document.addEventListener("keydown", function (event) {
  if (!(event.metaKey || event.ctrlKey)) return;
  const key = event.key.toLowerCase();
  if (key === "f") {
    event.preventDefault();
    open_find_dialog();
    return;
  }
  if (event.target instanceof Element && event.target.closest("input, textarea, select, [contenteditable]")) return;
  if (key === "0") {
    event.preventDefault();
    zoom_to_fit();
  } else if (key === "=" || key === "+") {
    event.preventDefault();
    set_zoom(zoom * 1.25);
  } else if (key === "-") {
    event.preventDefault();
    set_zoom(zoom / 1.25);
  }
});

let delete_annotation_elem = document.getElementById("delete-annotation-button");
delete_annotation_elem.addEventListener("click", delete_selected_annotation);
const annotation_color_input = document.getElementById("annotation-color");
annotation_color_input.addEventListener("input", function () {
  const color = annotation_color_input.value;
  Object.keys(annotation_colors).forEach((collection) => {
    annotation_colors[collection] = color;
  });
  if (pending_text_annotation) {
    update_annotation_color(pending_text_annotation, color);
    update_text_annotation_editor();
  } else if (selected_annotation) {
    update_annotation_color(selected_annotation, color);
  }
});
annotation_color_input.addEventListener("change", () => {
  if (!pending_text_annotation) record_change();
});

const annotation_font_size_input = document.getElementById("annotation-font-size");
annotation_font_size_input.addEventListener("change", function () {
  annotation_font_size = Number(annotation_font_size_input.value);
  const annotation = pending_text_annotation || selected_annotation;
  if (annotation?.collection !== "texts") return;
  annotations.texts[annotation.index].font_size = annotation_font_size;
  annotation.element.setAttribute("font-size", annotation_font_size);
  if (pending_text_annotation) {
    update_text_annotation_editor();
  } else {
    record_change();
  }
});

function get_annotation_font_size(text = {}) {
  return text.font_size ?? Math.max(16, (config?.size || 40) * 0.5);
}

function show_annotation_font_size(size) {
  if (![...annotation_font_size_input.options].some((option) => Number(option.value) === size)) {
    annotation_font_size_input.add(new Option(`${size} px`, size));
  }
  annotation_font_size_input.value = String(size);
}

// Non-standard attributes used internally to wire up interactivity (see fhh_move.js
// attribute selectors); PowerPoint's SVG parser rejects them, so strip them on export.
const CUSTOM_SVG_ATTRIBUTES = [
  "name",
  "sex",
  "mother_id",
  "father_id",
  "p_mother_id",
  "p_father_id",
  "child_id",
  "c_mother_id",
  "c_father_id",
  "stub_id",
  "data-adoption-decoration",
  "data-adoption-question-for",
  "data-annotation-selected",
];

function strip_custom_svg_attributes(svg_elem) {
  const clone = svg_elem.cloneNode(true);
  clone.querySelectorAll("#problem-highlights, .find-highlight, #collapse-toggles, [data-annotation-editor]").forEach((el) => el.remove());
  clone.querySelectorAll("*").forEach((el) => {
    CUSTOM_SVG_ATTRIBUTES.forEach((attr) => el.removeAttribute(attr));
  });
  return clone;
}

let save_svg_elem = document.getElementById("save-svg-button");
save_svg_elem.addEventListener("click", function () {
  try {
    const svg_elem = document.getElementById("svg");
    if (!svg_elem) throw new Error("No pedigree SVG is available to export.");

    const clean_svg_elem = strip_custom_svg_attributes(svg_elem);
    const svg_markup = new XMLSerializer().serializeToString(clean_svg_elem);
    const family_id = family_select.value?.trim() || "family";
    const filename = `${family_id}.svg`;

    const blob = new Blob([svg_markup], { type: "image/svg+xml" });
    const download_url = URL.createObjectURL(blob);
    const download_link = document.createElement("a");
    download_link.href = download_url;
    download_link.download = filename;
    document.body.appendChild(download_link);
    download_link.click();
    download_link.remove();
    URL.revokeObjectURL(download_url);
    show_save_export_status("File exported.", true);
  } catch (error) {
    show_save_export_status(`File export failed: ${error?.message || "Unknown error"}`, false);
  }
});

const pdf_layout_select = document.getElementById("pdf-layout-select");
pdf_layout_select.addEventListener("change", function () {
  const layout = pdf_layout_select.value;
  pdf_layout_select.value = "";
  if (layout) open_pdf_print_view(layout);
});

function open_pdf_print_view(layout) {
  const svg_elem = document.getElementById("svg");
  if (!svg_elem || !data) {
    show_save_export_status("Nothing to print yet.", false);
    return;
  }
  const print_window = window.open("", "_blank");
  if (!print_window) {
    show_save_export_status("Allow pop-ups for this site to create a PDF.", false);
    return;
  }

  const family_id = family_select.value?.trim() || "family";
  const doc = print_window.document;
  doc.title = `Pedigree ${family_id}`;

  const view_box = svg_elem.getAttribute("viewBox");
  const [view_x, view_y, view_width, view_height] = (view_box || "").split(/\s+/).map(Number);
  if (
    ![view_x, view_y, view_width, view_height].every(Number.isFinite) ||
    view_width <= 0 ||
    view_height <= 0
  ) {
    print_window.close();
    show_save_export_status("The pedigree has invalid dimensions and cannot be printed.", false);
    return;
  }

  const page_width_mm = 259;
  const page_height_mm = 195;
  const header_height_mm = 11;
  const main_height_mm = page_height_mm - header_height_mm;
  const image_width_mm = (view_width / view_height) * main_height_mm;
  const page_count =
    layout === "multiple-pages"
      ? Math.max(1, Math.ceil(image_width_mm / page_width_mm))
      : 1;

  const style = doc.createElement("style");
  style.textContent = `
    @page { size: letter landscape; margin: 10mm; }
    html, body { margin: 0; padding: 0; font-family: Arial, Helvetica, sans-serif; }
    .print-page { box-sizing: border-box; width: ${page_width_mm}mm; height: ${page_height_mm}mm; overflow: hidden; break-after: page; page-break-after: always; }
    .print-page:last-child { break-after: auto; page-break-after: auto; }
    .print-header { box-sizing: border-box; display: flex; justify-content: space-between; align-items: baseline; width: 100%; height: ${header_height_mm}mm; padding-bottom: 2mm; border-bottom: 1px solid #999; font-size: 8pt; }
    .print-header h1 { margin: 0; font-size: 10pt; }
    .print-main { position: relative; box-sizing: border-box; width: ${page_width_mm}mm; height: ${main_height_mm}mm; overflow: hidden; }
    .print-main svg { display: block; }
    .print-one-page svg { width: 100%; height: 100%; }
    .print-multiple-pages svg { position: absolute; top: 0; max-width: none; width: ${image_width_mm}mm; height: ${main_height_mm}mm; }
    @media screen { body { background: #555; } .print-page { margin: 12px auto; background: #fff; box-shadow: 0 1px 5px #222; } }
  `;
  doc.head.appendChild(style);

  const study = config?.study_name || study_name || "";
  const proband = data.general?.proband ? `Proband ${data.general.proband}` : "";
  for (let page_index = 0; page_index < page_count; page_index++) {
    const page = doc.createElement("section");
    page.className = "print-page";
    const header = doc.createElement("header");
    header.className = "print-header";
    const title = doc.createElement("h1");
    title.textContent = `Family ${family_id}`;
    const details = doc.createElement("div");
    const page_details =
      layout === "multiple-pages" && page_count > 1
        ? `Page ${page_index + 1} of ${page_count}`
        : "";
    details.textContent = [study, proband, new Date().toLocaleDateString(), page_details]
      .filter(Boolean)
      .join("  \u00b7  ");
    header.append(title, details);

    const main = doc.createElement("main");
    main.className = `print-main print-${layout}`;
    const clean_svg = strip_custom_svg_attributes(svg_elem);
    clean_svg.removeAttribute("width");
    clean_svg.removeAttribute("height");
    clean_svg.setAttribute("preserveAspectRatio", "xMidYMid meet");
    clean_svg.style.margin = "0";
    if (layout === "multiple-pages") {
      clean_svg.style.left = `-${page_index * page_width_mm}mm`;
    }
    main.appendChild(doc.importNode(clean_svg, true));
    page.append(header, main);
    doc.body.appendChild(page);
  }

  doc.close();
  print_window.focus();
  print_window.print();
}

let save_family_elem = document.getElementById("save-family-button");
if (save_family_elem) {
  save_family_elem.addEventListener("click", async function () {
    try {
      await save_family_json(data);
      show_save_export_status("File saved.", true);
    } catch (error) {
      console.error("Error saving family:", error);
      show_save_export_status(`File save failed: ${error?.message || "Unknown error"}`, false);
    }
  });
}

let raw_data_elem = document.getElementById("raw_data_button");
raw_data_elem.addEventListener("click", function () {
  const elem = document.getElementById("details_textbox");
  const raw_elem = document.getElementById("raw_data_text");
  if (raw_elem.style.display === "block") {
    raw_elem.style.display = "none";
    raw_data_elem.innerHTML = "Show Raw Data";
  } else {
    raw_elem.style.display = "block";
    raw_data_elem.innerHTML = "Hide Raw Data";
  }
});

let build_mode_actions_elem = document.getElementById("build-mode-actions");

function update_build_mode_actions_visibility() {
  if (!build_mode_actions_elem) return;
  const is_build_mode = config?.build_mode === true;
  if (save_family_elem) save_family_elem.style.display = is_build_mode ? "inline-block" : "none";
  build_mode_actions_elem.style.display = is_build_mode ? "flex" : "none";
}

let new_study_button_elem = document.getElementById("new-study-button");
if (new_study_button_elem) {
  new_study_button_elem.addEventListener("click", async function () {
    const entered_study_id = window.prompt("Enter new study ID");
    if (entered_study_id === null) return;

    const study_id = entered_study_id.trim();
    if (!study_id) {
      window.alert("Study ID is required.");
      return;
    }

    try {
      await create_study_directory(study_id);
      await check_for_studies();
      study_select.value = study_id;
      check_for_families(study_id);
    } catch (error) {
      console.error("Error creating study:", error);
      window.alert("Unable to create study. " + (error?.message || ""));
    }
  });
}

let new_family_button_elem = document.getElementById("new-family-button");
if (new_family_button_elem) {
  new_family_button_elem.addEventListener("click", async function () {
    const selected_study = study_select?.value?.trim();
    if (!selected_study) {
      window.alert("Please select a study first.");
      return;
    }

    const entered_family_id = window.prompt("Enter Family ID");
    if (entered_family_id === null) return;
    const family_id = entered_family_id.trim();
    if (!family_id) {
      window.alert("Family ID is required.");
      return;
    }

    const entered_proband_id = window.prompt("Enter Proband ID");
    if (entered_proband_id === null) return;
    const proband_id = entered_proband_id.trim();
    if (!proband_id) {
      window.alert("Proband ID is required.");
      return;
    }

    const entered_proband_name = window.prompt("Enter Proband Name");
    if (entered_proband_name === null) return;
    const proband_name = entered_proband_name.trim();

    try {
      await create_family_file(selected_study, family_id, proband_id, proband_name);
      await check_for_families(selected_study);
      family_select.value = family_id;
      family_select.dispatchEvent(new Event("change"));
    } catch (error) {
      console.error("Error creating family:", error);
      window.alert("Unable to create family. " + (error?.message || ""));
    }
  });
}

let action_mode_radio_elems = document.querySelectorAll('input[name="action_choice"]');
let current_action_mode = "details";
let shift_key_down = false;
let control_key_down = false;

function get_checked_action_radio_value() {
  const checked_radio = document.querySelector('input[name="action_choice"]:checked');
  if (!checked_radio) return null;
  return checked_radio.value;
}

function set_current_action_mode(mode) {
  current_action_mode = mode;
  update_modifier_action_preview();
}

function update_modifier_action_preview() {
  document.querySelectorAll(".radio-block label.modifier-preview, .radio-block label.modifier-suppressed").forEach((label) => {
    label.classList.remove("modifier-preview");
    label.classList.remove("modifier-suppressed");
  });

  if (current_action_mode !== "details" && !current_action_mode.startsWith("annotation-")) return;

  const preview_mode = control_key_down ? "free" : shift_key_down ? "slide" : null;
  if (preview_mode) {
    document.querySelector(`.radio-block label[for="${preview_mode}"]`)?.classList.add("modifier-preview");
    if (preview_mode !== current_action_mode) {
      const selected_radio = document.querySelector('input[name="action_choice"]:checked');
      if (selected_radio) {
        document.querySelector(`.radio-block label[for="${selected_radio.id}"]`)?.classList.add("modifier-suppressed");
      }
    }
  }
}

function is_pedigree_build_mode() {
  return current_action_mode == "details" && config?.build_mode === true;
}

set_current_action_mode(get_checked_action_radio_value() || "details");

document.addEventListener("keydown", function (event) {
  if (event.target instanceof Element && event.target.closest("input, textarea, select, [contenteditable]")) return;
  if (event.key === "Shift") shift_key_down = true;
  if (event.key === "Control") control_key_down = true;
  update_modifier_action_preview();
});

document.addEventListener("keyup", function (event) {
  if (event.key === "Shift") shift_key_down = false;
  if (event.key === "Control") control_key_down = false;
  update_modifier_action_preview();
});

window.addEventListener("blur", function () {
  shift_key_down = false;
  control_key_down = false;
  update_modifier_action_preview();
});

action_mode_radio_elems.forEach((radio_elem) => {
  radio_elem.addEventListener("change", function () {
    finish_pending_text_annotation();
    set_current_action_mode(radio_elem.value);
    clear_pending_line();
    if (radio_elem.value !== "annotation-select") {
      clear_selected_annotation();
    }
  });
});


document.addEventListener("DOMContentLoaded", async function () {
  set_selection_loading(true);
  try {
    const loadedConfig = await ensureConfigLoaded();
    if (loadedConfig) {
      config = loadedConfig;
      update_build_mode_actions_visibility();
    }
    
    const urlParams = new URLSearchParams(window.location.search);
    const family = urlParams.get("family");
    let filename = null;
    if (family) {
      filename = family + ".json";
    }
    const study = urlParams.get("study");

    const studies = await check_for_studies();

    if (study) {
      study_name = study;
    }
    // If no study param, leave blank option selected unless a family was specified in the URL

    if (study_name) {
      study_select.value = study_name;
      config = await load_study_config(study_name);
      update_build_mode_actions_visibility();
      await check_for_families(study_name);
    }
    if (filename) { 
      const result = await load_config_and_data(study_name, family, study_name);
      if (result) {
        const [d, a, c] = result;
        data = d;
        annotations = a;
        config = c;
        apply_saved_spacing();
        apply_saved_quadrant_colors();
        update_build_mode_actions_visibility();
        show_all_blocks();
        show_summary_block();
        set_study_summary();
        set_family_summary();
        reset_collapsed();
        display_pedigree();
        initialize_layout_history();
        zoom_to_fit();
        previous_study_value = study_select.value;
        previous_family_value = family_select.value;
      }
    }
  } catch (error) {
    console.error("Error fetching data:", error);
  } finally {
    set_selection_loading(false);
  }
});

function show_all_blocks() {
  const text_blocks = document.getElementsByClassName("textblock");
  Array.from(text_blocks).forEach(block => {
    block.style.display = "block";
  });

  const alert_blocks = document.getElementsByClassName("alertbar");
  Array.from(alert_blocks).forEach(block => {
    block.style.display = block.querySelector(".alert-line, .alert-status") ? "grid" : "none";
  });

  const pedigree_blocks = document.getElementsByClassName("fhh_pedigree");
  Array.from(pedigree_blocks).forEach(block => {
    block.style.display = "block";
  });
  
}



function add_placeholder_children() {
  for (const person_id in data["people"]) {
    if (is_childless(person_id)) {
      // console.log (person_id + " is childless");
    }
  }
}

export function display_pedigree() {
  finish_pending_text_annotation();
  clear_pending_line();
  clear_selected_annotation();
  show_annotation_font_size(annotation_font_size ?? get_annotation_font_size());
  set_data(data);
  other_alerts = {};
  automatic_x_offsets.clear();
  automatic_y_offsets.clear();

  reset_furthest_locations();
  const proband_id = data.general?.proband;

  if (!proband_id) {
    console.error("No proband ID found in data structure");
    return;
  }

  family_tree = build_entire_family_tree(proband_id);
  divorced_partnerships = find_divorced_partnerships(data.people, proband_id);
  divorce_notation_drawn.clear();
  const visible_people = new Set(family_tree);
  const multiple_births = find_multiple_birth_groups(data["people"]);
  multiple_birth_by_person = new Map();
  for (const group of multiple_births.groups) {
    if (group.members.every((id) => visible_people.has(id))) {
      for (const id of group.members) multiple_birth_by_person.set(id, group);
    }
  }
  for (const issue of multiple_births.issues) {
    if (visible_people.has(issue.person_id)) other_alerts[issue.person_id] = issue.message;
  }
  for (const id of ["save-svg-button", "pdf-layout-select", "reset-layout-button"]) {
    document.getElementById(id).disabled = false;
  }

  draw_frame();
  draw_family_tree(family_tree);
  refresh_detached_couple_labels();
  draw_collapsed_couple_lines();
  draw_annotation_lines();
  draw_annotation_arrows();
  draw_annotation_texts();
  draw_collapse_toggles();

  selected_problem_key = null;
  update_layout_problems();
  add_alert_bar();
  populate_find_list();
}

////////////////////// Collapsing branches

let collapsed_couples = new Set();

function couple_children(mother_id, father_id) {
  return Object.keys(data["people"]).filter((id) => data["people"][id].mother == mother_id && data["people"][id].father == father_id);
}

// The proband and their direct ancestors are never hidden.
function protected_people() {
  const kept = new Set();
  const walk = (id) => {
    if (!id || kept.has(id) || !data["people"][id]) return;
    kept.add(id);
    walk(data["people"][id].mother);
    walk(data["people"][id].father);
  };
  walk(data.general?.proband);
  return kept;
}

// Everyone below each collapsed couple, plus spouses who only married into those branches.
function compute_hidden_people() {
  const kept = protected_people();
  const hidden = new Set();
  const hide_branch = (id) => {
    if (kept.has(id) || hidden.has(id)) return;
    hidden.add(id);
    for (const child_id of find_all_children(id)) hide_branch(child_id);
  };
  for (const couple of collapsed_couples) {
    const [mother_id, father_id] = couple.split("|");
    couple_children(mother_id, father_id).forEach(hide_branch);
  }

  const people = data["people"];
  const married_in = (id) => !kept.has(id) && !hidden.has(id) && !people[id]?.mother && !people[id]?.father;
  for (const id of [...hidden]) {
    for (const child_id of find_all_children(id)) {
      const child = people[child_id];
      const other = child.mother == id ? child.father : child.mother;
      if (married_in(other) && find_all_children(other).every((c) => hidden.has(c))) hidden.add(other);
    }
    for (const partner of people[id].partners || []) {
      const spouse_id = partner?.spouse_id;
      if (married_in(spouse_id) && find_all_children(spouse_id).every((c) => hidden.has(c))) hidden.add(spouse_id);
    }
  }
  return hidden;
}

// Couples whose only children are collapsed get no connector from draw_connector, so draw their line here.
function draw_collapsed_couple_lines() {
  for (const couple of collapsed_couples) {
    const [mother_id, father_id] = couple.split("|");
    const mother = data["people"][mother_id];
    const father = data["people"][father_id];
    if (!mother || !father || mother.gen == null || father.gen == null) continue;
    if (couple_children(mother_id, father_id).some((id) => data["people"][id].gen != null)) continue;
    draw_line_between_parents(get_center(mother), get_center(father), mother_id, father_id);
  }
}

function draw_collapse_toggles() {
  const svg_elem = document.getElementById("svg");
  if (!svg_elem) return;
  svg_elem.querySelector("#collapse-toggles")?.remove();
  const kept = protected_people();
  const group = document.createElementNS(svgns, "g");
  group.setAttribute("id", "collapse-toggles");

  const couples = new Set(collapsed_couples);
  const ancestor = (id) => kept.has(id) && id != data.general?.proband;
  for (const id of family_tree) {
    const person = data["people"][id];
    if (!person?.mother || !person?.father || kept.has(id)) continue;
    // Collapsing under a couple who are both the proband's direct ancestors doesn't behave well, so it isn't offered there.
    if (ancestor(person.mother) && ancestor(person.father)) continue;
    couples.add(person.mother + "|" + person.father);
  }

  for (const couple of couples) {
    const [mother_id, father_id] = couple.split("|");
    const mother = data["people"][mother_id];
    const father = data["people"][father_id];
    if (!mother || !father || mother.gen == null || father.gen == null || mother.x == null || father.x == null) continue;
    const is_collapsed = collapsed_couples.has(couple);

    const toggle = document.createElementNS(svgns, "g");
    toggle.setAttribute("class", is_collapsed ? "collapse-toggle collapsed" : "collapse-toggle");
    toggle.dataset.couple = couple;
    const x = (mother.x + father.x) / 2;
    const y = (mother.y + father.y) / 2;
    const hit = document.createElementNS(svgns, "circle");
    hit.setAttribute("cx", x);
    hit.setAttribute("cy", y);
    hit.setAttribute("r", 14);
    hit.setAttribute("class", "collapse-hit");
    const marker = document.createElementNS(svgns, "circle");
    marker.setAttribute("cx", x);
    marker.setAttribute("cy", y);
    marker.setAttribute("r", 7);
    marker.setAttribute("class", "collapse-marker");
    const title = document.createElementNS(svgns, "title");
    title.textContent = is_collapsed ? "Show this couple's descendants" : "Hide this couple's descendants";
    toggle.append(title, hit, marker);

    toggle.addEventListener("mousedown", (event) => {
      event.stopPropagation();
      event.preventDefault();
    });
    toggle.addEventListener("click", (event) => {
      event.stopPropagation();
      toggle_collapse(couple);
    });
    group.appendChild(toggle);
  }
  svg_elem.appendChild(group);
}

function toggle_collapse(couple) {
  const marker_rect = () => document.querySelector(`#collapse-toggles [data-couple="${couple}"] .collapse-marker`)?.getBoundingClientRect();
  const before = marker_rect();

  if (collapsed_couples.has(couple)) collapsed_couples.delete(couple);
  else collapsed_couples.add(couple);
  set_hidden_people(compute_hidden_people());
  remember_moved_positions();
  display_pedigree();

  const after = marker_rect();
  if (before && after) keep_point_on_screen(after.left - before.left, after.top - before.top);
}

// Hand moves live only on the drawn people until saved; copy them over so a redraw keeps them.
function remember_moved_positions() {
  annotations = annotations || {};
  annotations.positions = annotations.positions || {};
  for (const [person_id, person] of Object.entries(data["people"])) {
    if (person.moved && person.x != null && person.y != null) {
      annotations.positions[person_id] = { x: person.x, y: person.y };
    }
  }
}

// Scrolls (padding the drawing if scrolling alone can't) so content that moved by dx/dy appears not to move.
function keep_point_on_screen(dx, dy) {
  const svg_elem = document.getElementById("svg");
  const want_left = main_elem.scrollLeft + dx;
  const want_top = main_elem.scrollTop + dy;
  if (want_left < 0) svg_elem.style.marginLeft = `${-want_left}px`;
  if (want_top < 0) svg_elem.style.marginTop = `${-want_top}px`;
  const max_left = main_elem.scrollWidth - main_elem.clientWidth;
  const max_top = main_elem.scrollHeight - main_elem.clientHeight;
  if (want_left > max_left) main_elem.style.paddingRight = `${want_left - max_left}px`;
  if (want_top > max_top) main_elem.style.paddingBottom = `${want_top - max_top}px`;
  main_elem.scrollLeft = Math.max(0, want_left);
  main_elem.scrollTop = Math.max(0, want_top);
}

function reset_collapsed() {
  collapsed_couples = new Set();
  set_hidden_people([]);
}

function add_alert_bar() {
  let active_alerts = false;
  const alert_elem = document.getElementById("alert");
  clearTimeout(alert_dismiss_timer);
  alert_dismiss_timer = null;
  alert_is_pinned = false;
  alert_elem.replaceChildren(clear_alert_elem);

  active_alerts |= add_overlap_alerts(alert_elem);
  active_alerts |= add_unplaced_people_alerts(alert_elem);
  active_alerts |= add_crossing_alerts(alert_elem);
  active_alerts |= add_other_alerts(alert_elem);
  active_alerts |= add_multiple_birth_adjacency_alerts(alert_elem);
  alert_elem.style.display = active_alerts ? "grid" : "none";

  if (!active_alerts) {
    alert_elem.style.backgroundColor = "white";
    alert_elem.style.border = "";
    return;
  }

  // Auto-dismiss of warnings is paused for now; they stay until fixed or closed with ×.
}

function show_save_export_status(message, succeeded) {
  const alert_elem = document.getElementById("alert");
  clearTimeout(alert_dismiss_timer);
  alert_dismiss_timer = null;
  alert_is_pinned = false;
  alert_elem.replaceChildren(clear_alert_elem);

  const status_elem = document.createElement("div");
  status_elem.className = "alert-status";
  status_elem.textContent = message;
  alert_elem.append(status_elem);
  alert_elem.style.backgroundColor = succeeded ? ALERT_TONES.success.background : ALERT_TONES.error.background;
  alert_elem.style.border = succeeded ? ALERT_TONES.success.border : ALERT_TONES.error.border;
  alert_elem.style.display = "grid";

  alert_dismiss_timer = setTimeout(function () {
    if (!alert_is_pinned) alert_elem.style.display = "none";
    alert_dismiss_timer = null;
  }, alert_auto_dismiss_delay);
}

function add_overlap_alerts(alert_elem) {
  const overlaps = check_for_overlaps(family_tree);

  if (overlaps && Object.keys(overlaps).length > 0) {
    alert_elem.style.backgroundColor = ALERT_TONES.error.background;
    alert_elem.style.border = ALERT_TONES.error.border;
    const p = document.createElement("p");
    p.classList.add("alert-line");
    alert_elem.append(p);
    add_alert_heading(p, "Overlaps:");
    for (const person_name in overlaps) {
      const button = create_button(person_name);
      p.append(button);
    }
    return true;
  } else {
    return false;
  }
}

function add_unplaced_people_alerts(alert_elem) {
  const missing_people = check_for_unplaced_people(data);

  if (missing_people && Object.keys(missing_people).length > 0) {
    alert_elem.style.backgroundColor = ALERT_TONES.error.background;
    alert_elem.style.border = ALERT_TONES.error.border;
    const p = document.createElement("p");
    p.classList.add("alert-line");
    alert_elem.append(p);
    add_alert_heading(p, "Missing People:");
    for (const index in missing_people) {
      const person_id = missing_people[index];
      const children = find_all_children(person_id);
      const text = person_id + " [" + children.length + "]";
      const button = create_button(text);
      button.title = "Show this person's details";
      button.addEventListener("click", () => {
        set_study_summary();
        set_details_of_person(person_id);
      });
      p.append(button);
    }
    return true;
  } else {
    return false;
  }
}

let layout_problems = { crossings: [], hits: [], multi_partner: [] };
let selected_problem_key = null;
const automatic_x_offsets = new Map();
const automatic_y_offsets = new Map();
const ALERT_TONES = {
  error: { background: "#FFF5F5", border: "1px solid #F1B0B0" },
  warning: { background: "#FFFBEA", border: "1px solid #EBCB72" },
  success: { background: "#F0F9F1", border: "1px solid #9BD3A6" },
};
let reported_problem_keys = new Set();
const MAX_PROBLEM_BUTTONS = 20;

function current_layout_positions() {
  const drawn_people = Object.fromEntries(
    family_tree
      .map((id) => [id, data["people"][id]])
      .filter(([, person]) => person && person.gen != null && person.loc != null)
  );
  for (const person of Object.values(drawn_people)) {
    const center = get_center(person);
    person.x = center.x;
    person.y = center.y;
  }
  return drawn_people;
}

function has_symbol_overlap(people) {
  const placed = Object.values(people).filter(
    (person) => Number.isFinite(person.x) && Number.isFinite(person.y)
  );
  for (let i = 0; i < placed.length; i++) {
    for (let j = i + 1; j < placed.length; j++) {
      if (
        Math.abs(placed[i].x - placed[j].x) < config.size &&
        Math.abs(placed[i].y - placed[j].y) < config.size
      ) {
        return true;
      }
    }
  }
  return false;
}

function apply_post_layout_adjustments() {
  const saved_positions = Object.values(annotations?.positions || {});
  if (
    saved_positions.some(
      (position) => Number.isFinite(position?.x) && Number.isFinite(position?.y)
    ) ||
    !Number.isFinite(config?.h_spacing) ||
    config.h_spacing <= 0 ||
    !Number.isFinite(config?.v_spacing) ||
    config.v_spacing <= 0
  ) {
    return;
  }

  const problem_count = (result) => result.crossings.length + result.hits.length;
  let people = current_layout_positions();
  let problems = find_layout_problems(people, config.size, sibship_bar_y);
  if (problems.crossings.length === 0 && problems.hits.length === 0) {
    return;
  }

  const original_count = problems.crossings.length + problems.hits.length;
  const original_multi_partners = new Set(
    problems.multi_partner.map((item) => item.person_id)
  );
  const proband_id = data.general?.proband;
  const proband = people[proband_id];
  if (!proband) return;

  const same_parents = (first_id, second_id) => {
    const first = data.people[first_id];
    const second = data.people[second_id];
    return Boolean(
      first?.mother &&
        first?.father &&
        first.mother === second?.mother &&
        first.father === second?.father
    );
  };
  const descendant_branch = (seed_ids) => {
    const branch = new Set(seed_ids.filter((id) => people[id]));
    let changed = true;
    while (changed) {
      changed = false;
      for (const id of branch) {
        for (const relative_id of multiple_birth_by_person.get(id)?.members || []) {
          if (people[relative_id] && !branch.has(relative_id)) {
            branch.add(relative_id);
            changed = true;
          }
        }
      }
      for (const [id, person] of Object.entries(people)) {
        if (
          !branch.has(id) &&
          ((person.mother && branch.has(person.mother)) ||
            (person.father && branch.has(person.father)))
        ) {
          branch.add(id);
          changed = true;
        }
      }
    }
    return branch;
  };
  const shift_branch_x = (branch, offset) => {
    for (const id of branch) {
      automatic_x_offsets.set(id, (automatic_x_offsets.get(id) || 0) + offset);
    }
  };
  const ancestor_distances = (start_id) => {
    const distances = new Map([[start_id, 0]]);
    const queue = [start_id];
    for (let index = 0; index < queue.length; index++) {
      const person = data.people[queue[index]] || {};
      for (const parent_id of [person.mother, person.father]) {
        if (parent_id && !distances.has(parent_id)) {
          distances.set(parent_id, distances.get(queue[index]) + 1);
          queue.push(parent_id);
        }
      }
    }
    return distances;
  };

  const direct_siblings = new Set();
  for (const [first, second] of problems.crossings) {
    const segments = [first, second];
    if (
      !segments.some(
        (segment) => segment.kind === "marriage" && segment.members.includes(proband_id)
      )
    ) {
      continue;
    }
    for (const segment of segments) {
      if (segment.kind === "stub" && same_parents(segment.child, proband_id)) {
        direct_siblings.add(segment.child);
      }
    }
  }
  for (const hit of problems.hits) {
    if (same_parents(hit.person_id, proband_id)) direct_siblings.add(hit.person_id);
  }

  for (const sibling_id of direct_siblings) {
    const partner_ids = (data.people[sibling_id]?.partners || [])
      .map((partner) => partner.spouse_id)
      .filter((id) => id && people[id]);
    if (partner_ids.length === 0) continue;
    const branch = descendant_branch([sibling_id, ...partner_ids]);
    if (multiple_birth_by_person.get(sibling_id)?.members.includes(proband_id)) continue;
    const right_edge = Math.max(...[...branch].map((id) => people[id].x));
    const target_right_edge = proband.x - config.size;
    if (right_edge > target_right_edge) {
      const steps = Math.ceil((right_edge - target_right_edge) / config.h_spacing);
      shift_branch_x(branch, -steps * config.h_spacing);
      people = current_layout_positions();
    }
  }

  for (const spouse_id of (data.people[proband_id].partners || []).map(
    (partner) => partner.spouse_id
  )) {
    if (!people[spouse_id]) continue;
    const other_partners = Object.entries(data.people)
      .filter(
        ([id, person]) =>
          id !== proband_id &&
          id !== spouse_id &&
          people[id] &&
          (person.partners || []).some((partner) => partner.spouse_id === spouse_id)
      )
      .map(([id]) => id);
    for (const other_partner of other_partners) {
      const related_crossing = problems.crossings.some(([first, second]) =>
        [first, second].some(
          (segment) =>
            (segment.kind === "marriage" || segment.kind === "drop") &&
            segment.members.includes(spouse_id) &&
            segment.members.includes(other_partner)
        )
      );
      if (!related_crossing) continue;
      const branch = descendant_branch([other_partner]);
      const branch_xs = [...branch].map((id) => people[id].x);
      const spouse_x = people[spouse_id].x;
      if (spouse_x > proband.x) {
        const left_edge = Math.min(...branch_xs);
        const target_left_edge = spouse_x + config.size;
        if (left_edge <= target_left_edge) {
          const steps = Math.ceil((target_left_edge - left_edge) / config.h_spacing);
          shift_branch_x(branch, steps * config.h_spacing);
          people = current_layout_positions();
        }
      } else {
        const right_edge = Math.max(...branch_xs);
        const target_right_edge = spouse_x - config.size;
        if (right_edge >= target_right_edge) {
          const steps = Math.ceil((right_edge - target_right_edge) / config.h_spacing);
          shift_branch_x(branch, -steps * config.h_spacing);
          people = current_layout_positions();
        }
      }
    }
  }

  const proband_ancestors = ancestor_distances(proband_id);
  const is_cousin = (person_id) => {
    const relative_ancestors = ancestor_distances(person_id);
    const common = [...proband_ancestors.keys()]
      .filter((id) => relative_ancestors.has(id))
      .sort(
        (left, right) =>
          proband_ancestors.get(left) + relative_ancestors.get(left) -
          (proband_ancestors.get(right) + relative_ancestors.get(right))
      );
    if (common.length === 0) return false;
    const nearest = common[0];
    return proband_ancestors.get(nearest) >= 2 && relative_ancestors.get(nearest) >= 2;
  };
  const is_half_aunt_or_uncle = (person_id) => {
    const relative_ancestors = ancestor_distances(person_id);
    const common = [...proband_ancestors.keys()]
      .filter((id) => relative_ancestors.has(id))
      .map((id) => ({
        id,
        proband_distance: proband_ancestors.get(id),
        relative_distance: relative_ancestors.get(id),
      }))
      .sort(
        (left, right) =>
          left.proband_distance + left.relative_distance -
          (right.proband_distance + right.relative_distance)
      );
    if (common.length === 0) return false;
    const nearest = common[0];
    const equally_near = common.filter(
      (item) =>
        item.proband_distance === nearest.proband_distance &&
        item.relative_distance === nearest.relative_distance
    );
    return (
      nearest.proband_distance === 2 &&
      nearest.relative_distance === 1 &&
      equally_near.length === 1
    );
  };
  const has_children = (person_id) =>
    Object.values(data.people).some(
      (person) => person.mother === person_id || person.father === person_id
    );

  people = current_layout_positions();
  problems = find_layout_problems(people, config.size, sibship_bar_y);
  const proband_marriage_crossings = problems.crossings.filter(([first, second]) =>
    [first, second].some(
      (segment) => segment.kind === "marriage" && segment.members.includes(proband_id)
    )
  );
  const nudged_cousins = new Set();
  for (const [first, second] of proband_marriage_crossings) {
    const cousin_stem = [first, second].find(
      (segment) => segment.kind === "stub" && is_cousin(segment.child)
    );
    if (!cousin_stem) continue;
    const group = multiple_birth_by_person.get(cousin_stem.child);
    const members = group?.members || [cousin_stem.child];
    if (group && members.some((id) => nudged_cousins.has(id))) continue;
    for (const id of members) {
      automatic_y_offsets.set(id, (automatic_y_offsets.get(id) || 0) - config.v_spacing / 2);
      if (group) nudged_cousins.add(id);
    }
    people = current_layout_positions();
    problems = find_layout_problems(people, config.size, sibship_bar_y);
  }

  const involved_people = new Set();
  for (const [first, second] of problems.crossings) {
    for (const segment of [first, second]) {
      if ((segment.kind === "stub" || segment.kind === "bar") && segment.child) {
        involved_people.add(segment.child);
      } else if (segment.kind === "marriage" || segment.kind === "drop") {
        segment.members.forEach((person_id) => involved_people.add(person_id));
      }
    }
  }
  for (const hit of problems.hits) involved_people.add(hit.person_id);
  const nudged_half_aunts = new Set();
  for (const person_id of involved_people) {
    const members = multiple_birth_by_person.get(person_id)?.members || [person_id];
    if (!is_half_aunt_or_uncle(person_id) || members.some(has_children) ||
        members.some((id) => nudged_half_aunts.has(id))) continue;
    for (const id of members) {
      automatic_y_offsets.set(id, (automatic_y_offsets.get(id) || 0) - config.v_spacing / 2);
      nudged_half_aunts.add(id);
    }
    people = current_layout_positions();
    problems = find_layout_problems(people, config.size, sibship_bar_y);
  }

  const final_problems = find_layout_problems(people, config.size, sibship_bar_y);
  const new_multi_partner = final_problems.multi_partner.some(
    (item) => !original_multi_partners.has(item.person_id)
  );
  if (
    problem_count(final_problems) >= original_count ||
    new_multi_partner ||
    has_symbol_overlap(people) ||
    [...new Set(multiple_birth_by_person.values())].some(
      (group) => !multiple_births_are_adjacent(group, people)
    )
  ) {
    automatic_x_offsets.clear();
    automatic_y_offsets.clear();
    current_layout_positions();
  }
}

// Recomputes crossings from current positions and redraws their highlights. With
// only_reported, problems that weren't reported at the last redraw are ignored.
function update_layout_problems(only_reported = false) {
  const svg_elem = document.getElementById("svg");
  if (!svg_elem || !data) return;
  const drawn_people = Object.fromEntries(family_tree.map((id) => [id, data["people"][id]]).filter(([, person]) => person));
  layout_problems = find_layout_problems(drawn_people, config.size, sibship_bar_y);
  if (only_reported) {
    const keep = (key) => reported_problem_keys.has(key);
    layout_problems = {
      multi_partner: layout_problems.multi_partner.filter((item) => keep(`multi|${item.person_id}`)),
      hits: layout_problems.hits.filter((hit) => keep(`hit|${segment_key(hit.segment)}|${hit.person_id}`)),
      crossings: layout_problems.crossings.filter(([s, t]) => keep(`cross|${[segment_key(s), segment_key(t)].sort().join("|")}`)),
    };
  } else {
    reported_problem_keys = current_problem_keys();
  }
  if (selected_problem_key && !current_problem_keys().has(selected_problem_key)) {
    selected_problem_key = null;
  }

  svg_elem.querySelector("#problem-highlights")?.remove();
  const { crossings, hits, multi_partner } = layout_problems;
  if (!selected_problem_key || (crossings.length === 0 && hits.length === 0 && multi_partner.length === 0)) return;

  const group = document.createElementNS(svgns, "g");
  group.setAttribute("id", "problem-highlights");
  group.setAttribute("pointer-events", "none");
  const highlight_segment = (segment, css_class = "problem-highlight") => {
    const line = document.createElementNS(svgns, "line");
    line.setAttribute("x1", segment.a[0]);
    line.setAttribute("y1", segment.a[1]);
    line.setAttribute("x2", segment.b[0]);
    line.setAttribute("y2", segment.b[1]);
    line.setAttribute("class", css_class);
    group.appendChild(line);
  };
  for (const item of multi_partner) {
    if (selected_problem_key === `multi|${item.person_id}`) {
      item.segments.forEach((segment) => highlight_segment(segment, "problem-highlight-soft"));
    }
  }
  for (const [s, t] of crossings) {
    const key = `cross|${[segment_key(s), segment_key(t)].sort().join("|")}`;
    if (selected_problem_key === key) {
      highlight_segment(s);
      highlight_segment(t);
    }
  }
  for (const hit of hits) {
    const key = `hit|${segment_key(hit.segment)}|${hit.person_id}`;
    if (selected_problem_key !== key) continue;
    highlight_segment(hit.segment);
    const person = data["people"][hit.person_id];
    const ring = document.createElementNS(svgns, "circle");
    ring.setAttribute("cx", person.x);
    ring.setAttribute("cy", person.y);
    ring.setAttribute("r", config.size * 0.75);
    ring.setAttribute("class", "problem-highlight");
    group.appendChild(ring);
  }
  svg_elem.appendChild(group);
}

// Drops the family number prefix (e.g. "05648-") that every ID in the family shares.
function short_id(person_id) {
  const prefix = (family_select.value || "").trim() + "-";
  return prefix.length > 1 && person_id.startsWith(prefix) ? person_id.slice(prefix.length) : person_id;
}

function describe_segment(segment) {
  if (segment.kind === "marriage" || segment.kind === "drop") return segment.members.map(short_id).join("+");
  return short_id(segment.child);
}

function set_alert_colors(alert_elem) {
  const lines = alert_elem.querySelectorAll(".alert-line");
  if (lines.length === 0) return;
  const only_soft = Array.from(lines).every((line) =>
    line.classList.contains("layout-problem-line")
      ? !line.querySelector(".alert-button:not(.alert-button-soft)")
      : false
  );
  const tone = only_soft ? ALERT_TONES.warning : ALERT_TONES.error;
  alert_elem.style.backgroundColor = tone.background;
  alert_elem.style.border = tone.border;
}

function segment_key(segment) {
  return `${segment.key}|${segment.kind}|${segment.child || ""}`;
}

function current_problem_keys() {
  const { crossings, hits, multi_partner } = layout_problems;
  return new Set([
    ...multi_partner.map((item) => `multi|${item.person_id}`),
    ...hits.map((hit) => `hit|${segment_key(hit.segment)}|${hit.person_id}`),
    ...crossings.map(([s, t]) => `cross|${[segment_key(s), segment_key(t)].sort().join("|")}`),
  ]);
}

// Each problem is its own self-describing button, so fixing one removes just that button.
function add_crossing_alerts(alert_elem) {
  const { crossings, hits, multi_partner } = layout_problems;
  const items = [
    ...multi_partner.map((item) => ({
      key: `multi|${item.person_id}`,
      text: `Multiple partners: ${short_id(item.person_id)}`,
      target: item.person_id,
      title: "Lines between this person's partners overlap; drag a partner aside to fix",
      soft: true,
    })),
    ...hits.map((hit) => ({
      key: `hit|${segment_key(hit.segment)}|${hit.person_id}`,
      text: `Line over ${short_id(hit.person_id)}: ${describe_segment(hit.segment)}`,
      target: hit.person_id,
    })),
    ...crossings.map(([s, t]) => ({
      key: `cross|${[segment_key(s), segment_key(t)].sort().join("|")}`,
      text: `Lines cross: ${describe_segment(s)} \u00d7 ${describe_segment(t)}`,
      target: s.child || s.members[0],
    })),
  ];
  if (items.length === 0) return false;

  const p = document.createElement("p");
  p.classList.add("alert-line", "layout-problem-line");
  p.problem_keys = items.map((item) => item.key);
  alert_elem.append(p);
  for (const item of items.slice(0, MAX_PROBLEM_BUTTONS)) {
    const button = create_button(item.text);
    button.dataset.problemKey = item.key;
    if (item.title) button.title = item.title;
    if (item.soft) button.classList.add("alert-button-soft");
    button.addEventListener("click", () => {
      selected_problem_key = item.key;
      update_layout_problems(true);
      center_person_in_view(item.target);
    });
    p.append(button);
  }
  update_more_note(p);
  set_alert_colors(alert_elem);
  return true;
}

function update_more_note(line) {
  line.querySelector(".alert-more")?.remove();
  const hidden = line.problem_keys.length - line.querySelectorAll("[data-problem-key]").length;
  if (hidden <= 0) return;
  const more = document.createElement("span");
  more.className = "alert-heading alert-more";
  more.textContent = `…and ${hidden} more (highlighted in red)`;
  line.append(more);
}

// After a hand edit, drop the warnings that are now fixed (new problems are not added until the next redraw).
function refresh_layout_problem_alerts() {
  const alert_elem = document.getElementById("alert");
  if (!alert_elem) return;
  const still_present = current_problem_keys();

  for (const line of alert_elem.querySelectorAll(".layout-problem-line")) {
    line.problem_keys = (line.problem_keys || []).filter((key) => still_present.has(key));
    line.querySelectorAll("[data-problem-key]").forEach((button) => {
      if (!still_present.has(button.dataset.problemKey)) button.remove();
    });
    if (line.problem_keys.length === 0) line.remove();
    else update_more_note(line);
  }

  if (!alert_elem.querySelector(".alert-line, .alert-status")) {
    alert_elem.style.display = "none";
    alert_elem.style.backgroundColor = "white";
    alert_elem.style.border = "";
  } else {
    set_alert_colors(alert_elem);
  }
}

function add_other_alerts(alert_elem) {
  // other_alerts is a global person_id -> message map in this file

  const person_ids = Object.keys(other_alerts);

  if (person_ids.length > 0) {
    alert_elem.style.backgroundColor = ALERT_TONES.error.background;
    alert_elem.style.border = ALERT_TONES.error.border;
    const p = document.createElement("p");
    p.classList.add("alert-line");
    alert_elem.append(p);
    add_alert_heading(p, "Other Alerts:");
    for (const person_id of person_ids) {
      const text = person_id + ": " + other_alerts[person_id];
      const button = create_button(text);
      p.append(button);
    }
    return true;
  } else {
    return false;
  }    
} 

function add_multiple_birth_adjacency_alerts(alert_elem) {
  const people = Object.fromEntries(family_tree.map((id) => [id, data["people"][id]]));
  const separated = [...new Set(multiple_birth_by_person.values())]
    .filter((group) => !multiple_births_are_adjacent(group, people));
  if (separated.length === 0) return false;

  const had_alerts = Boolean(alert_elem.querySelector(".alert-line, .alert-status"));
  const line = document.createElement("p");
  line.classList.add("alert-line", "multiple-birth-separation-line");
  add_alert_heading(line, "Multiple-birth siblings are not adjacent:");
  for (const group of separated) {
    const button = create_button(group.members.map(short_id).join(" + "));
    button.addEventListener("click", () => center_person_in_view(group.members[0]));
    line.append(button);
  }
  alert_elem.append(line);
  if (!had_alerts) {
    alert_elem.style.backgroundColor = ALERT_TONES.warning.background;
    alert_elem.style.border = ALERT_TONES.warning.border;
  }
  return true;
}

function refresh_multiple_birth_adjacency_alerts() {
  const alert_elem = document.getElementById("alert");
  alert_elem.querySelector(".multiple-birth-separation-line")?.remove();
  if (add_multiple_birth_adjacency_alerts(alert_elem)) {
    alert_elem.style.display = "grid";
  } else if (!alert_elem.querySelector(".alert-line, .alert-status")) {
    alert_elem.style.display = "none";
    alert_elem.style.backgroundColor = "white";
    alert_elem.style.border = "";
  }
}

function create_button(text) {
  let button = document.createElement("button");
  button.textContent = text;
  button.className = "alert-button";
  return button;
}

function add_alert_heading(alert_line, text) {
  const heading = document.createElement("span");
  heading.classList.add("alert-heading");
  heading.textContent = text;
  alert_line.append(heading);
}

function draw_frame() {
  const furthest_right = get_furthest_right();
  const furthest_left = get_furthest_left();
  const total_width = furthest_right - furthest_left + 1;
  const num_generations = get_generation_count();
  const oldest_generation = get_oldest_generation();

  center_offset.x = config.margin + -furthest_left * config.h_spacing;
  center_offset.y = config.margin + -oldest_generation * config.v_spacing;

  const width_of_svg = 2 * config.margin + total_width * config.h_spacing;
  const height_of_svg = 2 * config.margin + num_generations * config.v_spacing;

  const svgElem = create_svg(width_of_svg, height_of_svg);

  apply_post_layout_adjustments();
  fit_layout_inside_left_edge();
  for (const person_id in data["people"]) {
    const person = data["people"][person_id];
    if (person.gen != null && person.loc != null) {
      const center = get_center(person);
      expand_canvas_to_fit(center.x, center.y);
    }
  }

  draw_svg_header_info();

  //const r2 = draw_rectangle(width_of_svg - 2, height_of_svg - 2, 1, 1);
  //r2.setAttributeNS(null, "stroke", "black");
  //r2.setAttributeNS(null, "fill", "white");
  //r2.setAttributeNS(null, "stroke-width", "2");

  //  const center = draw_circle(10, center_offset.x, center_offset.y);
  //  center.setAttributeNS(null, "fill", "blue");
}

export function get_canvas_padding() {
  return (config?.size || 40) * 1.5;
}

function fit_layout_inside_left_edge() {
  const padding = get_canvas_padding();
  let saved_shift = 0;
  let automatic_shift = 0;
  for (const id of family_tree) {
    const saved = annotations?.positions?.[id];
    if (Number.isFinite(saved?.x) && Number.isFinite(saved?.y)) {
      saved_shift = Math.max(saved_shift, padding - saved.x);
    } else {
      const { x } = get_center(data.people[id]);
      if (Number.isFinite(x)) automatic_shift = Math.max(automatic_shift, padding - x);
    }
  }
  if (saved_shift > 0) transform_saved_coordinates("x", (value) => value + saved_shift);
  center_offset.x += Math.max(saved_shift, automatic_shift);
}

// Keep the left edge fixed while allowing the other sides to expand.
function expand_canvas_to_fit(x, y) {
  const svgElem = document.getElementById("svg");
  if (!svgElem) return;

  const viewBox = svgElem.getAttribute("viewBox");
  if (!viewBox) return;
  const [min_x, min_y, width, height] = viewBox.split(" ").map(Number);
  const padding = get_canvas_padding();

  const new_min_y = Math.min(min_y, y - padding);
  const new_max_x = Math.max(min_x + width, x + padding);
  const new_max_y = Math.max(min_y + height, y + padding);

  if (new_min_y === min_y && new_max_x === min_x + width && new_max_y === min_y + height) {
    return;
  }

  const new_width = new_max_x - min_x;
  const new_height = new_max_y - new_min_y;

  svgElem.setAttributeNS(null, "viewBox", min_x + " " + new_min_y + " " + new_width + " " + new_height);
  svgElem.setAttributeNS(null, "width", new_width * zoom);
  svgElem.setAttributeNS(null, "height", new_height * zoom);
}

// Called from fhh_move.js while the user drags a person outside the current canvas.
export function ensure_canvas_fits_point(x, y) {
  expand_canvas_to_fit(x, y);
}

export function create_svg(width, height) {
  const default_color = config.default_color || "lightblue";
  let svgElem = document.createElementNS(svgns, "svg");
  svgElem.setAttributeNS(null, "viewBox", "0 0 " + width + " " + height);
  svgElem.setAttributeNS(null, "width", width * zoom);
  svgElem.setAttributeNS(null, "height", height * zoom);
  svgElem.setAttributeNS(null, "fill", default_color);
  svgElem.setAttributeNS(null, "stroke", "black");
  svgElem.setAttributeNS(null, "stroke-width", "5");

  svgElem.style.display = "block";
  svgElem.id = "svg";
  add_annotation_arrow_marker(svgElem);

  var svgContainer = document.getElementById("main");
  svgContainer.innerHTML = "";
  svgContainer.style.paddingRight = "";
  svgContainer.style.paddingBottom = "";
  svgContainer.appendChild(svgElem);

  addSvgListeners(svgElem);
  svgElem.addEventListener("click", handle_line_annotation_click);
  svgElem.addEventListener("dblclick", handle_text_annotation_double_click);
  svgElem.addEventListener("mousemove", update_line_annotation_preview);
  svgElem.addEventListener("mousemove", update_annotation_hover);
  svgElem.addEventListener("mousedown", handle_person_mode_shortcut, true);
  svgElem.addEventListener("contextmenu", suppress_person_context_menu, true);
  svgElem.addEventListener("mousedown", select_annotation_on_mousedown);
  svgElem.addEventListener("mousedown", start_annotation_move);
  svgElem.addEventListener("mousemove", move_selected_annotation);
  svgElem.addEventListener("mouseup", finish_annotation_move);
  svgElem.addEventListener("mouseleave", finish_annotation_move);
  update_line_cursor();
  return svgElem;
}

function update_line_cursor() {
  const svg_elem = document.getElementById("svg");
  if (!svg_elem) return;
  if (dragging_annotation) {
    svg_elem.style.cursor = "grabbing";
  } else if (current_action_mode === "annotation-select" && selected_annotation) {
    svg_elem.style.cursor = "grab";
  } else if (current_action_mode !== "annotation-line" && current_action_mode !== "annotation-arrow") {
    svg_elem.style.cursor = "";
  } else {
    svg_elem.style.cursor = pending_line_start ? "crosshair" : pencil_cursor;
  }
}

function get_svg_point(svg_elem, event) {
  const screen_matrix = svg_elem.getScreenCTM();
  if (!screen_matrix) return null;

  const screen_point = svg_elem.createSVGPoint();
  screen_point.x = event.clientX;
  screen_point.y = event.clientY;
  return screen_point.matrixTransform(screen_matrix.inverse());
}

function find_person_symbol_at_event(svg_elem, event) {
  const screen_point = svg_elem.createSVGPoint();
  screen_point.x = event.clientX;
  screen_point.y = event.clientY;

  for (const element of svg_elem.querySelectorAll("rect[name], circle[name], polygon[name]")) {
    const person_id = element.getAttribute("name");
    if (!data?.people?.[person_id]) continue;

    const transform = element.getScreenCTM();
    if (!transform) continue;
    const local_point = screen_point.matrixTransform(transform.inverse());
    const in_fill = typeof element.isPointInFill === "function" && element.isPointInFill(local_point);
    const in_stroke = typeof element.isPointInStroke === "function" && element.isPointInStroke(local_point);
    if (in_fill || in_stroke) return { person_id, element };
  }
  return null;
}

function handle_person_mode_shortcut(event) {
  const annotation_mode = current_action_mode.startsWith("annotation-");
  const has_modifier = event.shiftKey || event.ctrlKey;
  if (!annotation_mode && !(current_action_mode === "details" && has_modifier)) return;

  const person = find_person_symbol_at_event(event.currentTarget, event);
  if (!person) return;

  event.stopPropagation();
  if (has_modifier) event.preventDefault();
  if (annotation_mode) {
    finish_pending_text_annotation();
    clear_pending_line();
  }

  const action = event.ctrlKey ? "free" : event.shiftKey ? "slide" : "details";
  if (action === "details") {
    set_study_summary();
    set_details_of_person(person.person_id);
  } else if (action === "free") {
    start_free_move(event, person.element);
  } else {
    start_slide_move(event, person.element);
  }
}

function suppress_person_context_menu(event) {
  if (!event.ctrlKey) return;
  if (current_action_mode !== "details" && !current_action_mode.startsWith("annotation-")) return;
  if (find_person_symbol_at_event(event.currentTarget, event)) event.preventDefault();
}

function update_annotation_hover(event) {
  if (dragging_annotation) return;

  if ((current_action_mode === "annotation-line" || current_action_mode === "annotation-arrow") && find_person_symbol_at_event(event.currentTarget, event)) {
    event.currentTarget.style.cursor = "default";
    return;
  }

  if (pending_line_start && (current_action_mode === "annotation-line" || current_action_mode === "annotation-arrow")) {
    update_line_cursor();
    return;
  }

  const point = get_svg_point(event.currentTarget, event);
  if (point && find_annotation_at_point(point)) {
    event.currentTarget.style.cursor = "grab";
  } else {
    update_line_cursor();
  }
}

function select_annotation_on_mousedown(event) {
  if (pending_line_start && (current_action_mode === "annotation-line" || current_action_mode === "annotation-arrow")) return;

  const point = get_svg_point(event.currentTarget, event);
  const hit_annotation = point ? find_annotation_at_point(point) : null;
  if (hit_annotation) activate_annotation_selection(event.currentTarget, hit_annotation);
}

function activate_annotation_selection(svg_elem, annotation) {
  clear_pending_line();
  const select_radio = document.getElementById("annotation-select");
  if (select_radio && !select_radio.checked) {
    select_radio.checked = true;
    select_radio.dispatchEvent(new Event("change"));
  }
  set_selected_annotation(annotation);
  svg_elem.style.cursor = "grab";
}

function handle_line_annotation_click(event) {
  const svg_elem = event.currentTarget;
  if (find_person_symbol_at_event(svg_elem, event)) return;

  const point = get_svg_point(svg_elem, event);
  if (!point) return;

  const completing_line = pending_line_start &&
    (current_action_mode === "annotation-line" || current_action_mode === "annotation-arrow");
  const hit_annotation = completing_line ? null : find_annotation_at_point(point);
  if (hit_annotation) {
    activate_annotation_selection(svg_elem, hit_annotation);
    return;
  }

  if (current_action_mode === "annotation-text") {
    start_text_annotation(point);
    return;
  }

  if (current_action_mode === "annotation-select") {
    set_selected_annotation(null);
    return;
  }

  if (current_action_mode !== "annotation-line" && current_action_mode !== "annotation-arrow") return;

  if (!pending_line_start) {
    pending_line_start = { x: point.x, y: point.y };
    const collection = current_action_mode === "annotation-arrow" ? "arrows" : "lines";
    pending_line_element = current_action_mode === "annotation-arrow"
      ? draw_arrow(point.x, point.y, point.x, point.y, annotation_colors.arrows)
      : draw_line(point.x, point.y, point.x, point.y);
    pending_line_element.setAttribute("stroke", annotation_colors[collection]);
    pending_line_element.setAttribute("stroke-width", "2");
    pending_line_element.setAttribute("pointer-events", "none");
    update_line_cursor();
    return;
  }

  pending_line_element.setAttribute("x2", point.x);
  pending_line_element.setAttribute("y2", point.y);
  annotations = annotations || {};
  const collection = current_action_mode === "annotation-arrow" ? "arrows" : "lines";
  annotations[collection] = Array.isArray(annotations[collection]) ? annotations[collection] : [];
  const annotation_index = annotations[collection].length;
  annotations[collection].push({
    x1: pending_line_start.x,
    y1: pending_line_start.y,
    x2: point.x,
    y2: point.y,
    color: annotation_colors[collection],
  });
  pending_line_element.setAttribute("data-annotation-collection", collection);
  pending_line_element.setAttribute("data-annotation-index", annotation_index);
  pending_line_start = null;
  pending_line_element = null;
  update_line_cursor();
  record_change();
}

function handle_text_annotation_double_click(event) {
  const point = get_svg_point(event.currentTarget, event);
  if (!point) return;

  const hit_annotation = find_annotation_at_point(point);
  if (!hit_annotation || hit_annotation.collection !== "texts") return;

  event.preventDefault();
  const select_radio = document.getElementById("annotation-select");
  if (select_radio && !select_radio.checked) {
    select_radio.checked = true;
    select_radio.dispatchEvent(new Event("change"));
  }
  set_selected_annotation(hit_annotation);
  start_text_annotation_edit(hit_annotation);
}

function update_line_annotation_preview(event) {
  if ((current_action_mode !== "annotation-line" && current_action_mode !== "annotation-arrow") || !pending_line_element) return;

  const point = get_svg_point(event.currentTarget, event);
  if (!point) return;
  pending_line_element.setAttribute("x2", point.x);
  pending_line_element.setAttribute("y2", point.y);
}

function clear_pending_line() {
  pending_line_start = null;
  pending_line_element?.remove();
  pending_line_element = null;
  update_line_cursor();
}

function draw_annotation_lines() {
  if (!Array.isArray(annotations?.lines)) return;

  annotations.lines.forEach((line, index) => {
    const line_elem = draw_line(line.x1, line.y1, line.x2, line.y2);
    line_elem.setAttribute("stroke", line.color || "#000000");
    line_elem.setAttribute("stroke-width", "2");
    line_elem.setAttribute("pointer-events", "none");
    line_elem.setAttribute("data-annotation-collection", "lines");
    line_elem.setAttribute("data-annotation-index", index);
  });
}

function draw_annotation_arrows() {
  if (!Array.isArray(annotations?.arrows)) return;

  annotations.arrows.forEach((arrow, index) => {
    const arrow_elem = draw_arrow(arrow.x1, arrow.y1, arrow.x2, arrow.y2, arrow.color || "#000000");
    arrow_elem.setAttribute("stroke-width", "2");
    arrow_elem.setAttribute("pointer-events", "none");
    arrow_elem.setAttribute("data-annotation-collection", "arrows");
    arrow_elem.setAttribute("data-annotation-index", index);
  });
}

function draw_annotation_texts() {
  if (!Array.isArray(annotations?.texts)) return;

  annotations.texts.forEach((text, index) => {
    create_annotation_text_element(text, index);
  });
}

function create_annotation_text_element(text, index) {
  const text_elem = document.createElementNS(svgns, "text");
  text_elem.setAttribute("x", text.x);
  text_elem.setAttribute("y", text.y);
  text_elem.setAttribute("dominant-baseline", "hanging");
  text_elem.setAttribute("font-family", "Arial, sans-serif");
  text_elem.setAttribute("font-size", get_annotation_font_size(text));
  text_elem.style.whiteSpace = "pre";
  text_elem.setAttribute("fill", text.color || "#000000");
  text_elem.setAttribute("stroke", "none");
  text_elem.setAttribute("pointer-events", "none");
  text_elem.setAttribute("data-annotation-collection", "texts");
  text_elem.setAttribute("data-annotation-index", index);
  text_elem.textContent = text.text || "";
  document.getElementById("svg").appendChild(text_elem);
  return text_elem;
}

function start_text_annotation(point) {
  finish_pending_text_annotation();
  annotations = annotations || {};
  annotations.texts = Array.isArray(annotations.texts) ? annotations.texts : [];

  const text_annotation = {
    x: point.x, y: point.y, text: "", color: annotation_colors.texts,
    font_size: annotation_font_size ?? get_annotation_font_size(),
  };
  const text_index = annotations.texts.length;
  annotations.texts.push(text_annotation);
  const text_element = create_annotation_text_element(text_annotation, text_index);
  open_text_annotation_editor(text_annotation, text_element, text_index, true);
}

function start_text_annotation_edit(annotation) {
  finish_pending_text_annotation();
  const text_annotation = annotations.texts[annotation.index];
  open_text_annotation_editor(text_annotation, annotation.element, annotation.index, false);
}

function open_text_annotation_editor(text_annotation, text_element, text_index, is_new) {
  const container = document.createElementNS(svgns, "foreignObject");
  container.setAttribute("data-annotation-editor", "true");
  const line = document.createElement("div");
  line.style.fontFamily = "Arial, sans-serif";
  line.style.lineHeight = "normal";
  line.style.whiteSpace = "pre";
  const editor = document.createElement("div");
  editor.className = "annotation-text-editor";
  editor.contentEditable = "plaintext-only";
  editor.setAttribute("role", "textbox");
  editor.setAttribute("aria-label", "Annotation text");
  editor.textContent = text_annotation.text || "";
  const baseline = document.createElement("span");
  baseline.style.cssText = "display:inline-block;width:0;height:0;vertical-align:baseline";
  baseline.setAttribute("aria-hidden", "true");
  line.append(editor, baseline);
  container.append(line);
  text_element.parentNode.append(container);
  text_element.removeAttribute("data-annotation-selected");

  pending_text_annotation = {
    collection: "texts",
    index: text_index,
    item: text_annotation,
    element: text_element,
    editor,
    container,
    line,
    baseline,
    is_new,
    original_item: { ...text_annotation },
  };
  show_annotation_font_size(get_annotation_font_size(text_annotation));
  update_text_annotation_editor();
  for (const type of ["mousedown", "click", "dblclick"]) {
    editor.addEventListener(type, (event) => event.stopPropagation());
  }
  editor.addEventListener("input", function () {
    const text = editor.textContent.replace(/[\r\n]/g, " ");
    if (editor.textContent !== text) {
      editor.textContent = text;
      const selection = document.getSelection();
      selection.selectAllChildren(editor);
      selection.collapseToEnd();
    }
    text_annotation.text = text;
    text_element.textContent = text;
    update_text_annotation_editor();
  });
  editor.addEventListener("keydown", function (key_event) {
    if (key_event.isComposing) return;
    if (key_event.key === "Enter") {
      key_event.preventDefault();
      finish_pending_text_annotation();
    } else if (key_event.key === "Escape") {
      key_event.preventDefault();
      cancel_pending_text_annotation();
    }
  });
  editor.focus();
}

function update_text_annotation_editor() {
  if (!pending_text_annotation) return;
  const { item, element, container, line, editor, baseline } = pending_text_annotation;
  const size = get_annotation_font_size(item);
  line.style.fontSize = `${size}px`;
  editor.style.caretColor = item.color || "#000000";
  container.setAttribute("width", Math.max(160, element.getComputedTextLength() + size));
  container.setAttribute("height", size * 2);

  // Measure the SVG's hanging baseline against the HTML caret's alphabetic baseline.
  const probe = element.cloneNode(true);
  probe.removeAttribute("data-annotation-collection");
  probe.removeAttribute("data-annotation-index");
  probe.setAttribute("visibility", "hidden");
  probe.textContent = "Mg";
  element.parentNode.append(probe);
  const hanging_top = probe.getBBox().y;
  probe.setAttribute("dominant-baseline", "alphabetic");
  const baseline_offset = hanging_top - probe.getBBox().y;
  probe.remove();
  container.setAttribute("x", item.x);
  container.setAttribute("y", item.y + baseline_offset - baseline.offsetTop);
}

function finish_pending_text_annotation() {
  if (!pending_text_annotation) return;

  const pending = pending_text_annotation;
  pending.item.text = pending.editor.textContent.replace(/[\r\n]/g, " ");
  pending.element.textContent = pending.item.text;
  pending.container.remove();
  pending_text_annotation = null;
  if (selected_annotation?.element === pending.element) {
    pending.element.setAttribute("data-annotation-selected", "true");
  }

  if (!pending.item.text.trim()) {
    remove_annotation_at(pending.collection, pending.index);
  }
  record_change();
}

function cancel_pending_text_annotation() {
  if (!pending_text_annotation) return;

  const pending = pending_text_annotation;
  pending.container.remove();
  pending_text_annotation = null;
  if (pending.is_new) {
    remove_annotation_at(pending.collection, pending.index);
  } else {
    annotations.texts[pending.index] = pending.original_item;
    pending.element.textContent = pending.original_item.text || "";
    pending.element.setAttribute("font-size", get_annotation_font_size(pending.original_item));
    pending.element.setAttribute("fill", pending.original_item.color || "#000000");
    set_selected_annotation(selected_annotation);
  }
}

function find_annotation_at_point(point) {
  let nearest_annotation = null;
  let nearest_distance = annotation_endpoint_tolerance;

  ["lines", "arrows", "texts"].forEach((collection) => {
    const items = annotations?.[collection];
    if (!Array.isArray(items)) return;

    items.forEach((item, index) => {
      const element = document.querySelector(
        `#svg [data-annotation-collection="${collection}"][data-annotation-index="${index}"]`
      );
      if (!element) return;

      const distance = collection === "texts"
        ? distance_to_text(point, element)
        : distance_to_segment(point, item);
      if (distance <= nearest_distance) {
        nearest_distance = distance;
        nearest_annotation = { collection, index, element };
      }
    });
  });

  return nearest_annotation;
}

function distance_to_segment(point, segment) {
  const delta_x = segment.x2 - segment.x1;
  const delta_y = segment.y2 - segment.y1;
  const length_squared = delta_x * delta_x + delta_y * delta_y;
  const projection = length_squared === 0
    ? 0
    : Math.max(0, Math.min(1, ((point.x - segment.x1) * delta_x + (point.y - segment.y1) * delta_y) / length_squared));
  const nearest_x = segment.x1 + projection * delta_x;
  const nearest_y = segment.y1 + projection * delta_y;
  return Math.hypot(point.x - nearest_x, point.y - nearest_y);
}

function distance_to_text(point, element) {
  const bounds = element.getBBox();
  const distance_x = Math.max(bounds.x - point.x, 0, point.x - bounds.x - bounds.width);
  const distance_y = Math.max(bounds.y - point.y, 0, point.y - bounds.y - bounds.height);
  return Math.hypot(distance_x, distance_y);
}

function get_annotation_move_target(point, annotation) {
  if (annotation.collection === "texts") {
    return distance_to_text(point, annotation.element) <= annotation_selection_tolerance ? "whole" : null;
  }

  const item = annotations[annotation.collection][annotation.index];
  const start_distance = Math.hypot(point.x - item.x1, point.y - item.y1);
  const end_distance = Math.hypot(point.x - item.x2, point.y - item.y2);
  if (Math.min(start_distance, end_distance) <= annotation_endpoint_tolerance) {
    return start_distance <= end_distance ? "start" : "end";
  }
  return distance_to_segment(point, item) <= annotation_selection_tolerance ? "whole" : null;
}

function start_annotation_move(event) {
  if (current_action_mode !== "annotation-select") return;

  const point = get_svg_point(event.currentTarget, event);
  if (!point) return;
  const hit_annotation = find_annotation_at_point(point);
  if (!hit_annotation) return;

  set_selected_annotation(hit_annotation);
  const move_target = get_annotation_move_target(point, hit_annotation);
  if (!move_target) return;

  const item = annotations[hit_annotation.collection][hit_annotation.index];
  annotation_move_origin = {
    target: move_target,
    point,
    x: item.x,
    y: item.y,
    x1: item.x1,
    y1: item.y1,
    x2: item.x2,
    y2: item.y2,
  };
  dragging_annotation = true;
  event.preventDefault();
  update_line_cursor();
}

function move_selected_annotation(event) {
  if (!dragging_annotation || !selected_annotation || !annotation_move_origin) return;

  const point = get_svg_point(event.currentTarget, event);
  if (!point) return;

  const delta_x = point.x - annotation_move_origin.point.x;
  const delta_y = point.y - annotation_move_origin.point.y;
  const item = annotations[selected_annotation.collection][selected_annotation.index];
  if (selected_annotation.collection === "texts") {
    item.x = annotation_move_origin.x + delta_x;
    item.y = annotation_move_origin.y + delta_y;
    selected_annotation.element.setAttribute("x", item.x);
    selected_annotation.element.setAttribute("y", item.y);
  } else if (annotation_move_origin.target === "start") {
    item.x1 = annotation_move_origin.x1 + delta_x;
    item.y1 = annotation_move_origin.y1 + delta_y;
    selected_annotation.element.setAttribute("x1", item.x1);
    selected_annotation.element.setAttribute("y1", item.y1);
  } else if (annotation_move_origin.target === "end") {
    item.x2 = annotation_move_origin.x2 + delta_x;
    item.y2 = annotation_move_origin.y2 + delta_y;
    selected_annotation.element.setAttribute("x2", item.x2);
    selected_annotation.element.setAttribute("y2", item.y2);
  } else {
    item.x1 = annotation_move_origin.x1 + delta_x;
    item.y1 = annotation_move_origin.y1 + delta_y;
    item.x2 = annotation_move_origin.x2 + delta_x;
    item.y2 = annotation_move_origin.y2 + delta_y;
    selected_annotation.element.setAttribute("x1", item.x1);
    selected_annotation.element.setAttribute("y1", item.y1);
    selected_annotation.element.setAttribute("x2", item.x2);
    selected_annotation.element.setAttribute("y2", item.y2);
  }
  event.preventDefault();
}

function finish_annotation_move() {
  if (!dragging_annotation) return;
  dragging_annotation = false;
  annotation_move_origin = null;
  update_line_cursor();
  record_change();
}

function set_selected_annotation(annotation) {
  if (selected_annotation?.element) {
    const previous_item = annotations?.[selected_annotation.collection]?.[selected_annotation.index];
    const previous_color = previous_item?.color || "#000000";
    if (selected_annotation.collection === "texts") {
      selected_annotation.element.setAttribute("fill", previous_color);
      selected_annotation.element.removeAttribute("data-annotation-selected");
    } else {
      selected_annotation.element.setAttribute("stroke", previous_color);
      selected_annotation.element.setAttribute("stroke-width", "2");
    }
  }

  selected_annotation = annotation;
  if (selected_annotation?.element) {
    const item = annotations?.[selected_annotation.collection]?.[selected_annotation.index];
    const color = item?.color || "#000000";
    Object.keys(annotation_colors).forEach((collection) => {
      annotation_colors[collection] = color;
    });
    annotation_color_input.value = color;
    if (selected_annotation.collection === "texts") {
      selected_annotation.element.setAttribute("fill", color);
      selected_annotation.element.setAttribute("data-annotation-selected", "true");
      annotation_font_size = get_annotation_font_size(item);
      show_annotation_font_size(annotation_font_size);
    } else {
      selected_annotation.element.setAttribute("stroke", "#d34b35");
      selected_annotation.element.setAttribute("stroke-width", "5");
    }
  }
  delete_annotation_elem.disabled = !selected_annotation;
  update_line_cursor();
}

function update_annotation_color(annotation, color) {
  const item = annotations?.[annotation.collection]?.[annotation.index];
  if (!item) return;
  item.color = color;

  const is_selected = selected_annotation?.collection === annotation.collection && selected_annotation.index === annotation.index;
  if (annotation.collection === "texts") {
    annotation.element.setAttribute("fill", color);
  } else {
    annotation.element.setAttribute("stroke", is_selected ? "#d34b35" : color);
    if (annotation.collection === "arrows") {
      const marker_id = add_annotation_arrow_marker(document.getElementById("svg"), color);
      annotation.element.setAttribute("marker-end", `url(#${marker_id})`);
    }
  }
}

function clear_selected_annotation() {
  set_selected_annotation(null);
}

function delete_selected_annotation() {
  finish_pending_text_annotation();
  if (!selected_annotation) return;

  const { collection, index, element } = selected_annotation;
  element.remove();
  remove_annotation_at(collection, index);
  record_change();
}

function remove_annotation_at(collection, index) {
  if (!Array.isArray(annotations?.[collection])) return;
  document.querySelector(
    `#svg [data-annotation-collection="${collection}"][data-annotation-index="${index}"]`
  )?.remove();
  annotations[collection].splice(index, 1);
  if (selected_annotation?.collection === collection) {
    if (selected_annotation.index === index) {
      clear_selected_annotation();
    } else if (selected_annotation.index > index) {
      selected_annotation.index -= 1;
    }
  }
  document
    .querySelectorAll(`#svg [data-annotation-collection="${collection}"]`)
    .forEach((annotation_element, remaining_index) => {
      annotation_element.setAttribute("data-annotation-index", remaining_index);
    });
}

function add_annotation_arrow_marker(svg_elem, color = "#000000") {
  const defs = document.createElementNS(svgns, "defs");
  const marker = document.createElementNS(svgns, "marker");
  const color_id = color.toLowerCase().replace(/[^a-z0-9]/g, "") || "000000";
  const marker_id = `annotation-arrowhead-${color_id}`;
  const existing_marker = svg_elem.querySelector(`#${marker_id}`);
  if (existing_marker) return marker_id;

  marker.setAttribute("id", marker_id);
  marker.setAttribute("markerWidth", "8");
  marker.setAttribute("markerHeight", "8");
  marker.setAttribute("markerUnits", "userSpaceOnUse");
  marker.setAttribute("refX", "8");
  marker.setAttribute("refY", "4");
  marker.setAttribute("orient", "auto");

  const arrowhead = document.createElementNS(svgns, "path");
  arrowhead.setAttribute("d", "M 0 0 L 8 4 L 0 8 z");
  arrowhead.setAttribute("fill", color);
  arrowhead.setAttribute("stroke", "none");
  marker.appendChild(arrowhead);
  defs.appendChild(marker);
  svg_elem.appendChild(defs);
  return marker_id;
}
///////////////////////////////////////////////

function draw_family_tree(family_tree) {

  ``;
  for (const person_id in data["people"]) {
    const person = data["people"][person_id];
    if (person.gen != null && person.loc != null) {
      draw_person_connectors(person_id);
    }
  }

  draw_childless_partner_lines();

  for (const person_id in data["people"]) {
    const person = data["people"][person_id];
    if (person.gen != null && person.loc != null) {
      draw_person(person_id);
    }
  }

  draw_proband_arrow();
}

function draw_proband_arrow() {
  let proband_id = data.general?.proband;

  if (!proband_id) {
    console.error("No proband ID found in data");
    return;
  }

  let proband = data["people"][proband_id];
  const adoption_bracket = adoption_notation(proband.adoption).bracket;
  const bracket_padding = adoption_bracket_padding(config.size);

  if (proband.demographics.gender == "Male") {
    const arrow_x = adoption_bracket
      ? proband.x + config.size / 2 + bracket_padding + 4
      : proband.x + config.size / 2 + 3;
    const arrow_y = adoption_bracket ? proband.y + config.size / 4 : proband.y + 17;
    let arrow_line = draw_line(
      arrow_x,
      arrow_y,
      arrow_x + 29,
      arrow_y + 15
    );
    arrow_line.setAttributeNS(null, "id", proband_id);
    arrow_line.setAttributeNS(null, "stroke-width", "2");
    let arrow_triange = draw_triangle(
      arrow_x,
      arrow_y,
      arrow_x + 18,
      arrow_y + 1,
      arrow_x + 11,
      arrow_y + 13
    );
    arrow_triange.setAttributeNS(null, "id", proband_id);
    arrow_triange.setAttributeNS(null, "is_decoration", "true");
  } else {
    const arrow_x = adoption_bracket
      ? proband.x - config.size / 2 - bracket_padding - 4
      : proband.x - (config.size / 2) * 0.7071 - 7;
    const arrow_y = adoption_bracket
      ? proband.y + config.size / 4
      : proband.y + (config.size / 2) * 0.7071 - 5;
    let arrow_line = draw_line(
      arrow_x,
      arrow_y,
      arrow_x - 30,
      arrow_y + 20
    );
    arrow_line.setAttributeNS(null, "id", proband_id);
    arrow_line.setAttributeNS(null, "stroke-width", "2");
    let arrow_triange = draw_triangle(
      arrow_x,
      arrow_y,
      arrow_x - 17,
      arrow_y + 2,
      arrow_x - 9,
      arrow_y + (adoption_bracket ? 13 : 15)
    );

    arrow_triange.setAttributeNS(null, "id", proband_id);
    arrow_triange.setAttributeNS(null, "is_decoration", "true");
  }
}

function draw_person(person_id) {
  const person = data["people"][person_id];
  const notation = get_pedigree_notation(person);

  if (notation.triangle) {
    draw_pregnancy_triangle(person_id);
  } else if (person["demographics"]["gender"] == "Male") {
    draw_male(person_id);
    draw_quadrants_male(person_id);
  } else if (person["demographics"]["gender"] == "Female") {
    draw_female(person_id);
    draw_quadrants_female(person_id);
  } else {
    draw_unknown(person_id);
    draw_quadrants_unknown(person_id);
  }

  if (notation.slash) draw_slash(person_id, notation.triangle);
  if (notation.label) draw_outcome_label(person_id, notation.label);
  draw_adoption_notation(person_id);
}

function draw_adoption_notation(person_id) {
  const person = data.people[person_id];
  const notation = adoption_notation(person?.adoption);
  if (!notation.bracket && !notation.question) return;

  const center = get_center(person);
  if (notation.bracket) {
    for (const segment of adoption_bracket_segments(center, config.size)) {
      const bracket = draw_line(...segment);
      bracket.setAttribute("id", person_id);
      bracket.setAttribute("stroke-width", "1.5");
      bracket.setAttribute("pointer-events", "none");
      bracket.setAttribute("data-adoption-decoration", "bracket");
    }
  }

  if (!notation.question) return;
  const stub = [...document.querySelectorAll("[stub_id]")]
    .find((element) => element.getAttribute("stub_id") === person_id);
  const connector = stub && Object.fromEntries(
    ["x1", "y1", "x2", "y2"].map((key) => [key, Number(stub.getAttribute(key))])
  );
  const question_position = adoption_question_position(
    center, config.size, notation.bracket, connector
  );
  draw_adoption_question(person_id, question_position);
}

function draw_adoption_question(person_id, position) {
  const question = draw_label("?", position.x, position.y);
  question.setAttribute("id", person_id);
  question.setAttribute("font-size", Math.max(10, Math.min(14, config.size * 0.28)));
  question.setAttribute("font-weight", "bold");
  question.setAttribute("dominant-baseline", "central");
  question.setAttribute("paint-order", "stroke");
  question.setAttribute("stroke", "white");
  question.setAttribute("stroke-width", "3");
  question.setAttribute("pointer-events", "none");
  question.setAttribute("data-adoption-decoration", "question");
  question.setAttribute("data-adoption-question-for", person_id);
}

function draw_person_connectors(person_id) {
  //  console.log(person_id);
  const person = data["people"][person_id];

  if (person) draw_connector(person_id, person.mother, person.father);
}

// Couples with children get their line from draw_connector; this covers couples known only from `partners`.
function draw_childless_partner_lines() {
  const people = data["people"];
  const has_child = new Set();
  for (const id in people) {
    if (people[id].mother && people[id].father) {
      has_child.add(people[id].mother + "|" + people[id].father);
      has_child.add(people[id].father + "|" + people[id].mother);
    }
  }
  const drawn = new Set();
  for (const id in people) {
    const person = people[id];
    if (person.gen == null || person.loc == null) continue;
    for (const partner of person.partners || []) {
      const spouse = people[partner?.spouse_id];
      if (!spouse || spouse.gen == null || spouse.loc == null) continue;
      const key = [id, partner.spouse_id].sort().join("|");
      if (drawn.has(key) || has_child.has(id + "|" + partner.spouse_id)) continue;
      drawn.add(key);
      const female_first = person.demographics?.gender == "Female";
      const [mother_id, father_id] = female_first ? [id, partner.spouse_id] : [partner.spouse_id, id];
      draw_line_between_parents(get_center(people[mother_id]), get_center(people[father_id]), mother_id, father_id);
    }
  }
}

export function refresh_detached_couple_labels(moved_id) {
  for (const { mother, father } of get_detached_couples()) {
    if (moved_id && moved_id !== mother && moved_id !== father) continue;
    const first = data.people[mother];
    const second = data.people[father];
    const x = (first.x + second.x) / 2;
    const y = Math.min(first.y, second.y) - config.size * 0.75;
    const existing = document.querySelector(`#svg [data-detached-couple="${mother}"]`);
    const label = existing || draw_label("Not connected to proband", x, y);
    label.setAttribute("data-detached-couple", mother);
    label.setAttribute("pointer-events", "none");
    label.setAttribute("x", x);
    label.setAttribute("y", y);
    const bounds = label.getBBox();
    expand_canvas_to_fit(bounds.x, bounds.y);
    expand_canvas_to_fit(bounds.x + bounds.width, bounds.y + bounds.height);
  }
}

function get_center(person) {
  let center = {};

  const saved_position = annotations?.positions?.[person.id];
  if (
    Number.isFinite(saved_position?.x) &&
    Number.isFinite(saved_position?.y)
  ) {
    center.x = saved_position.x;
    center.y = saved_position.y;
  } else {
    center.x =
      center_offset.x +
      config.margin +
      person.loc * config.h_spacing +
      (automatic_x_offsets.get(person.id) || 0);
    center.y =
      center_offset.y +
      config.margin +
      person.gen * config.v_spacing +
      (automatic_y_offsets.get(person.id) || 0);
  }

  return center;
}

//////////////////////

function show_summary_block() {
  const summary_elem = document.getElementsByClassName("summary-display-section");
  summary_elem[0].style.display = "block";
  const person_elem = document.getElementsByClassName("person-display-section");
  person_elem[0].style.display = "none";

  summary_elem[0].innerHTML = "";
}


function add_collapsible_summary_toggle(header_cell, tbody, label) {
  header_cell.style.cursor = "pointer";
  header_cell.textContent = "\u25BC " + label;
  header_cell.addEventListener("click", function () {
    const is_collapsed = tbody.style.display === "none";
    tbody.style.display = is_collapsed ? "" : "none";
    header_cell.textContent = (is_collapsed ? "\u25BC " : "\u25B6 ") + label;
  });
}

function set_study_summary() { 
  const summary_elem = document.getElementsByClassName("study-display-section");
  summary_elem[0].innerHTML = "";

  const study_name = config.study_name || "Unknown Study";
  const study = data.general?.study;

  const table = document.createElement("table");
  table.classList.add("data-display-table");
  const thead = document.createElement("thead");
  const headerRow = document.createElement("tr");
  const codeHeader = document.createElement("th");
  codeHeader.colSpan = 2;
  headerRow.appendChild(codeHeader);
  thead.appendChild(headerRow);
  table.appendChild(thead);
  const tbody = document.createElement("tbody");

  if (config.quadrants && Object.keys(config.quadrants).length > 0) {
    add_quadrant_row_to_table(tbody, "Top Right", "top_right", config.quadrants?.top_right);
    add_quadrant_row_to_table(tbody, "Top Left", "top_left", config.quadrants?.top_left);
    add_quadrant_row_to_table(tbody, "Bottom Left", "bottom_left", config.quadrants?.bottom_left);
    add_quadrant_row_to_table(tbody, "Bottom Right", "bottom_right", config.quadrants?.bottom_right);
  } else {
    const row = document.createElement("tr");
    const cell = document.createElement("td");
    cell.colSpan = 2;
    cell.textContent = "No quadrant information available";
    cell.style.fontStyle = "italic";
    cell.style.color = "#888";
    row.appendChild(cell);
    tbody.appendChild(row);
  }

  table.appendChild(tbody);
  summary_elem[0].appendChild(table);
  add_collapsible_summary_toggle(codeHeader, tbody, study_name + " - Study Summary");

}

function set_family_summary() {  
  const summary_elem = document.getElementsByClassName("summary-display-section");
 
  const proband_id = data.general?.proband;
  const study = data.general?.study;
  const family_classification = data.general?.family_classification;
  const family_genetic_status = data.general?.family_genetic_status;
  const last_updated = format_last_updated(data.general?.data_pulled_dtm || data.general?.last_updated);
  
  
  const number_of_people = Object.keys(data.people).length;
  const number_of_diagnoses = Object.values(data.people).reduce((acc, person) => acc + (person.diseases ? person.diseases.length : 0), 0);
  const number_of_procedures = Object.values(data.people).reduce((acc, person) => acc + (person.procedures ? person.procedures.length : 0), 0);

  const annotations_updated_at = format_last_updated(annotations?.updated_at);
  const annotations_updated_by = annotations?.updated_by;

  const table = document.createElement("table");
  table.classList.add("data-display-table");
  const thead = document.createElement("thead");
  const headerRow = document.createElement("tr");
  const codeHeader = document.createElement("th");
  codeHeader.colSpan = 2;
  headerRow.appendChild(codeHeader);
  thead.appendChild(headerRow);
  table.appendChild(thead);
  const tbody = document.createElement("tbody");
  add_row_to_table(tbody, "Proband", proband_id);
  add_row_to_table(tbody, "Family Classification", family_classification);
  add_row_to_table(tbody, "Family Genetic Status", family_genetic_status);
  add_row_to_table(tbody, "Last Updated", last_updated);
  add_row_to_table(tbody, "Locations Updated", annotations_updated_at);
  add_row_to_table(tbody, "Locations Updated By", annotations_updated_by);
  add_row_to_table(tbody, "People", number_of_people);
  add_row_to_table(tbody, "Diagnoses", number_of_diagnoses);
  add_row_to_table(tbody, "Procedures", number_of_procedures);
  table.appendChild(tbody);
  summary_elem[0].appendChild(table);
  add_collapsible_summary_toggle(codeHeader, tbody, proband_id + " - Family Summary");

}


function set_raw_data_of_person(person_id) {
  const elem = document.getElementById("raw_data_text");
  elem.innerHTML = "";
  const pre = document.createElement("pre");
  pre.textContent = JSON.stringify(data["people"][person_id], null, 2);
  pre.classList.add("raw_data");
  elem.appendChild(pre);
}

function set_optional_text_field(person, key, value) {
  const trimmed_value = value.trim();
  person[key] = trimmed_value ? trimmed_value : null;
}

function show_demographics_edit_dialog(person) {
  return new Promise((resolve) => {
    const dialog = document.createElement("dialog");
    dialog.classList.add("edit-dialog");

    const form = document.createElement("form");
    form.classList.add("edit-dialog-form");
    form.method = "dialog";

    const title = document.createElement("h3");
    title.textContent = "Edit Demographics";
    form.appendChild(title);

    const { isDeceased, deathDate } = get_deceased_state(person);

    const sex_row = document.createElement("label");
    sex_row.classList.add("edit-dialog-row");
    const sex_label = document.createElement("span");
    sex_label.textContent = "Sex";
    const sex_select = document.createElement("select");
    sex_select.name = "gender";
    ["Male", "Female", "Unknown"].forEach((option_value) => {
      const option = document.createElement("option");
      option.value = option_value;
      option.textContent = option_value;
      if ((person.demographics?.gender || "Unknown") == option_value) option.selected = true;
      sex_select.appendChild(option);
    });
    sex_row.appendChild(sex_label);
    sex_row.appendChild(sex_select);
    form.appendChild(sex_row);

    const birthdate_row = document.createElement("label");
    birthdate_row.classList.add("edit-dialog-row");
    const birthdate_label = document.createElement("span");
    birthdate_label.textContent = "Birthdate";
    const birthdate_input = document.createElement("input");
    birthdate_input.type = "date";
    birthdate_input.name = "born";
    birthdate_input.value = person.born || "";
    birthdate_row.appendChild(birthdate_label);
    birthdate_row.appendChild(birthdate_input);
    form.appendChild(birthdate_row);

    const deceased_row = document.createElement("label");
    deceased_row.classList.add("edit-dialog-row");
    const deceased_label = document.createElement("span");
    deceased_label.textContent = "Deceased";
    const deceased_select = document.createElement("select");
    deceased_select.name = "is_deceased";
    [
      { value: "false", label: "False" },
      { value: "true", label: "True" },
    ].forEach((opt) => {
      const option = document.createElement("option");
      option.value = opt.value;
      option.textContent = opt.label;
      if ((isDeceased ? "true" : "false") == opt.value) option.selected = true;
      deceased_select.appendChild(option);
    });
    deceased_row.appendChild(deceased_label);
    deceased_row.appendChild(deceased_select);
    form.appendChild(deceased_row);

    const deathdate_row = document.createElement("label");
    deathdate_row.classList.add("edit-dialog-row");
    deathdate_row.setAttribute("id", "deathdate-row");
    const deathdate_label = document.createElement("span");
    deathdate_label.textContent = "Deathdate";
    const deathdate_input = document.createElement("input");
    deathdate_input.type = "date";
    deathdate_input.name = "deathdate";
    deathdate_input.value = deathDate || "";
    deathdate_row.appendChild(deathdate_label);
    deathdate_row.appendChild(deathdate_input);
    form.appendChild(deathdate_row);

    const pedigree_symbol_row = document.createElement("label");
    pedigree_symbol_row.classList.add("edit-dialog-row");
    const pedigree_symbol_label = document.createElement("span");
    pedigree_symbol_label.textContent = "Pedigree Symbol";
    const pedigree_symbol_input = document.createElement("input");
    pedigree_symbol_input.type = "text";
    pedigree_symbol_input.name = "pedigree_symbol";
    pedigree_symbol_input.value = person.pedigree_symbol || "";
    pedigree_symbol_row.appendChild(pedigree_symbol_label);
    pedigree_symbol_row.appendChild(pedigree_symbol_input);
    form.appendChild(pedigree_symbol_row);

    function toggle_deathdate_visibility() {
      const selected = deceased_select.value === "true";
      deathdate_row.style.display = selected ? "grid" : "none";
      if (!selected) deathdate_input.value = "";
    }

    deceased_select.addEventListener("change", toggle_deathdate_visibility);
    toggle_deathdate_visibility();

    const actions = document.createElement("div");
    actions.classList.add("edit-dialog-actions");

    const cancel_button = document.createElement("button");
    cancel_button.type = "button";
    cancel_button.textContent = "Cancel";

    const save_button = document.createElement("button");
    save_button.type = "button";
    save_button.textContent = "Save";

    actions.appendChild(cancel_button);
    actions.appendChild(save_button);
    form.appendChild(actions);
    dialog.appendChild(form);
    document.body.appendChild(dialog);

    cancel_button.addEventListener("click", function () {
      dialog.close();
      dialog.remove();
      resolve(null);
    });

    save_button.addEventListener("click", function () {
      const result = {
        gender: sex_select.value,
        born: birthdate_input.value,
        is_deceased: deceased_select.value,
        deathdate: deathdate_input.value,
        pedigree_symbol: pedigree_symbol_input.value,
      };

      dialog.close();
      dialog.remove();
      resolve(result);
    });

    dialog.addEventListener("cancel", function () {
      dialog.remove();
      resolve(null);
    });

    dialog.showModal();
  });
}

async function edit_demographics_of_person(person_id) {
  const person = data["people"][person_id];
  if (!person) return;

  if (!person.demographics) person.demographics = {};

  const updated = await show_demographics_edit_dialog(person);
  if (!updated) return;

  person.demographics.gender = updated.gender.trim() ? updated.gender.trim() : null;
  set_optional_text_field(person, "born", updated.born);
  person.deceased = updated.is_deceased === "true";
  set_optional_text_field(person, "deathdate", updated.deathdate);
  if (!person.deceased) person.deathdate = null;
  set_optional_text_field(person, "pedigree_symbol", updated.pedigree_symbol);

  set_demographics_of_person(person_id);
  set_raw_data_of_person(person_id);
  display_pedigree();
}

function show_add_diagnosis_dialog() {
  const diagnosis_fields = [
    { key: "code", label: "Code", type: "text" },
    { key: "shorthand", label: "Shorthand", type: "text" },
    { key: "age_of_diagnosis", label: "Age at Diagnosis", type: "text" },
    { key: "date_of_diagnosis", label: "Date of Diagnosis", type: "date" },
    { key: "laterality", label: "Laterality", type: "text" },
    { key: "d_num", label: "Diagnosis #", type: "text" },
  ];

  return show_item_dialog({
    title: "Add Diagnosis",
    submit_text: "Add",
    fields: diagnosis_fields,
    initial_values: {},
    validate: (diagnosis, inputs) => {
      if (!diagnosis.code && !diagnosis.shorthand) {
        inputs.code.focus();
        return false;
      }
      return true;
    },
  });
}

async function add_diagnosis_to_person(person_id) {
  const person = data["people"][person_id];
  if (!person) return;

  const diagnosis = await show_add_diagnosis_dialog();
  if (!diagnosis) return;

  if (!person.diseases) person.diseases = [];
  person.diseases.push(diagnosis);

  set_diagnoses_of_person(person_id);
  set_raw_data_of_person(person_id);
  display_pedigree();
}

function show_edit_diagnosis_dialog(existing_diagnosis) {
  const diagnosis_fields = [
    { key: "code", label: "Code", type: "text" },
    { key: "shorthand", label: "Shorthand", type: "text" },
    { key: "age_of_diagnosis", label: "Age at Diagnosis", type: "text" },
    { key: "date_of_diagnosis", label: "Date of Diagnosis", type: "date" },
    { key: "laterality", label: "Laterality", type: "text" },
    { key: "d_num", label: "Diagnosis #", type: "text" },
  ];

  return show_item_dialog({
    title: "Edit Diagnosis",
    submit_text: "Save",
    fields: diagnosis_fields,
    initial_values: existing_diagnosis || {},
    validate: (diagnosis, inputs) => {
      if (!diagnosis.code && !diagnosis.shorthand) {
        inputs.code.focus();
        return false;
      }
      return true;
    },
  });
}

async function edit_diagnosis_of_person(person_id, diagnosis_index) {
  const person = data["people"][person_id];
  if (!person || !person.diseases || !person.diseases[diagnosis_index]) return;

  const existing_diagnosis = person.diseases[diagnosis_index];
  const updated_diagnosis = await show_edit_diagnosis_dialog(existing_diagnosis);
  if (!updated_diagnosis) return;

  person.diseases[diagnosis_index] = { ...existing_diagnosis, ...updated_diagnosis };

  set_diagnoses_of_person(person_id);
  set_raw_data_of_person(person_id);
  display_pedigree();
}

function remove_diagnosis_from_person(person_id, diagnosis_index) {
  const person = data["people"][person_id];
  if (!person || !person.diseases || !person.diseases[diagnosis_index]) return;

  const diagnosis = person.diseases[diagnosis_index];
  const diagnosis_label = diagnosis.code || get_diagnosis_display_name(diagnosis) || ("Diagnosis #" + (diagnosis_index + 1));
  const confirmation = window.confirm("Remove diagnosis '" + diagnosis_label + "'?");
  if (!confirmation) return;

  person.diseases.splice(diagnosis_index, 1);

  set_diagnoses_of_person(person_id);
  set_raw_data_of_person(person_id);
  display_pedigree();
}

function show_add_procedure_dialog() {
  const procedure_fields = [
    { key: "code", label: "Code", type: "text" },
    { key: "shorthand", label: "Shorthand", type: "text" },
    { key: "date_of_procedure", label: "Date of Procedure", type: "date" },
    { key: "proc_num", label: "Procedure #", type: "text" },
  ];

  return show_item_dialog({
    title: "Add Procedure",
    submit_text: "Add",
    fields: procedure_fields,
    initial_values: {},
    validate: (procedure, inputs) => {
      if (!procedure.code && !procedure.shorthand) {
        inputs.code.focus();
        return false;
      }
      return true;
    },
  });
}

async function add_procedure_to_person(person_id) {
  const person = data["people"][person_id];
  if (!person) return;

  const procedure = await show_add_procedure_dialog();
  if (!procedure) return;

  if (!person.procedures) person.procedures = [];
  person.procedures.push(procedure);

  set_procedures_of_person(person_id);
  set_raw_data_of_person(person_id);
  display_pedigree();
}

function show_edit_procedure_dialog(existing_procedure) {
  const procedure_fields = [
    { key: "code", label: "Code", type: "text" },
    { key: "shorthand", label: "Shorthand", type: "text" },
    { key: "date_of_procedure", label: "Date of Procedure", type: "date" },
    { key: "proc_num", label: "Procedure #", type: "text" },
  ];

  return show_item_dialog({
    title: "Edit Procedure",
    submit_text: "Save",
    fields: procedure_fields,
    initial_values: existing_procedure || {},
    validate: (procedure, inputs) => {
      if (!procedure.code && !procedure.shorthand) {
        inputs.code.focus();
        return false;
      }
      return true;
    },
  });
}

function show_item_dialog(options) {
  const {
    title,
    submit_text,
    fields,
    initial_values,
    validate,
  } = options;

  return new Promise((resolve) => {
    const dialog = document.createElement("dialog");
    dialog.classList.add("edit-dialog");

    const form = document.createElement("form");
    form.classList.add("edit-dialog-form");
    form.method = "dialog";

    const title_elem = document.createElement("h3");
    title_elem.textContent = title;
    form.appendChild(title_elem);

    const inputs = {};
    fields.forEach((field) => {
      const row = document.createElement("label");
      row.classList.add("edit-dialog-row");

      const label = document.createElement("span");
      label.textContent = field.label;

      const input = document.createElement("input");
      input.type = field.type;
      input.name = field.key;
      input.value = initial_values[field.key] || "";

      row.appendChild(label);
      row.appendChild(input);
      form.appendChild(row);
      inputs[field.key] = input;
    });

    const actions = document.createElement("div");
    actions.classList.add("edit-dialog-actions");

    const cancel_button = document.createElement("button");
    cancel_button.type = "button";
    cancel_button.textContent = "Cancel";

    const save_button = document.createElement("button");
    save_button.type = "button";
    save_button.textContent = submit_text;

    actions.appendChild(cancel_button);
    actions.appendChild(save_button);
    form.appendChild(actions);
    dialog.appendChild(form);
    document.body.appendChild(dialog);

    cancel_button.addEventListener("click", function () {
      dialog.close();
      dialog.remove();
      resolve(null);
    });

    save_button.addEventListener("click", function () {
      const item = {};
      fields.forEach((field) => {
        const value = inputs[field.key].value;
        item[field.key] = field.type == "date" ? value : value.trim();
      });

      if (!validate(item, inputs)) {
        return;
      }

      dialog.close();
      dialog.remove();
      resolve(item);
    });

    dialog.addEventListener("cancel", function () {
      dialog.remove();
      resolve(null);
    });

    dialog.showModal();
  });
}

async function edit_procedure_of_person(person_id, procedure_index) {
  const person = data["people"][person_id];
  if (!person || !person.procedures || !person.procedures[procedure_index]) return;

  const existing_procedure = person.procedures[procedure_index];
  const updated_procedure = await show_edit_procedure_dialog(existing_procedure);
  if (!updated_procedure) return;

  person.procedures[procedure_index] = { ...existing_procedure, ...updated_procedure };

  set_procedures_of_person(person_id);
  set_raw_data_of_person(person_id);
  display_pedigree();
}

function remove_procedure_from_person(person_id, procedure_index) {
  const person = data["people"][person_id];
  if (!person || !person.procedures || !person.procedures[procedure_index]) return;

  const procedure = person.procedures[procedure_index];
  const procedure_label = procedure.code || procedure.shorthand || ("Procedure #" + (procedure_index + 1));
  const confirmation = window.confirm("Remove procedure '" + procedure_label + "'?");
  if (!confirmation) return;

  person.procedures.splice(procedure_index, 1);
  remove_procedure_quadrant_flags(person, procedure);

  set_procedures_of_person(person_id);
  set_raw_data_of_person(person_id);
  display_pedigree();
}

function delete_person_from_data(person_id) {
  const person = data["people"][person_id];
  if (!person) return;

  const person_name = person.name || person_id;
  const confirmation = window.confirm(
    "Delete " + person_name + " (" + person_id + ")? This cannot be undone."
  );
  if (!confirmation) return;

  delete data["people"][person_id];

  for (const candidate_id in data["people"]) {
    const candidate = data["people"][candidate_id];
    if (candidate.mother == person_id) candidate.mother = null;
    if (candidate.father == person_id) candidate.father = null;
  }

  if (annotations && annotations["positions"]) {
    delete annotations["positions"][person_id];
  }

  if (data.general?.proband == person_id) {
    const remaining_people = Object.keys(data["people"]);
    data.general.proband = remaining_people.length > 0 ? remaining_people[0] : null;
  }

  show_summary_block();
  set_study_summary();
  set_family_summary();

  const raw_elem = document.getElementById("raw_data_text");
  if (raw_elem) raw_elem.innerHTML = "";

  display_pedigree();
}

function person_has_no_parents(person) {
  const has_mother = Boolean(person?.mother);
  const has_father = Boolean(person?.father);
  return !has_mother && !has_father;
}

function show_add_parents_dialog() {
  return new Promise((resolve) => {
    const dialog = document.createElement("dialog");
    dialog.classList.add("edit-dialog");

    const form = document.createElement("form");
    form.classList.add("edit-dialog-form");
    form.method = "dialog";

    const title = document.createElement("h3");
    title.textContent = "Add Parents";
    form.appendChild(title);

    const fields = [
      { key: "mother_id", label: "Mother ID", type: "text" },
      { key: "mother_name", label: "Mother Name", type: "text" },
      { key: "father_id", label: "Father ID", type: "text" },
      { key: "father_name", label: "Father Name", type: "text" },
    ];

    const inputs = {};
    fields.forEach((field) => {
      const row = document.createElement("label");
      row.classList.add("edit-dialog-row");

      const label = document.createElement("span");
      label.textContent = field.label + (field.key.endsWith("_id") ? " *" : " (optional)");

      const input = document.createElement("input");
      input.type = field.type;
      input.name = field.key;

      row.appendChild(label);
      row.appendChild(input);
      form.appendChild(row);
      inputs[field.key] = input;
    });

    const error_text = document.createElement("div");
    error_text.classList.add("edit-dialog-error");
    form.appendChild(error_text);

    const actions = document.createElement("div");
    actions.classList.add("edit-dialog-actions");

    const cancel_button = document.createElement("button");
    cancel_button.type = "button";
    cancel_button.textContent = "Cancel";

    const save_button = document.createElement("button");
    save_button.type = "button";
    save_button.textContent = "Add Parents";

    actions.appendChild(cancel_button);
    actions.appendChild(save_button);
    form.appendChild(actions);
    dialog.appendChild(form);
    document.body.appendChild(dialog);

    cancel_button.addEventListener("click", function () {
      dialog.close();
      dialog.remove();
      resolve(null);
    });

    save_button.addEventListener("click", function () {
      const result = {
        mother_id: inputs.mother_id.value.trim(),
        mother_name: inputs.mother_name.value.trim(),
        father_id: inputs.father_id.value.trim(),
        father_name: inputs.father_name.value.trim(),
      };

      if (!result.mother_id) {
        error_text.textContent = "Mother ID is required.";
        inputs.mother_id.focus();
        return;
      }

      if (!result.father_id) {
        error_text.textContent = "Father ID is required.";
        inputs.father_id.focus();
        return;
      }

      if (result.mother_id === result.father_id) {
        error_text.textContent = "Mother ID and Father ID must be different.";
        inputs.father_id.focus();
        return;
      }

      dialog.close();
      dialog.remove();
      resolve(result);
    });

    dialog.addEventListener("cancel", function () {
      dialog.remove();
      resolve(null);
    });

    dialog.showModal();
  });
}

function build_parent_person(parent_id, parent_name, gender) {
  return {
    id: parent_id,
    name: parent_name || parent_id,
    demographics: { gender: gender },
    mother: null,
    father: null,
    diseases: [],
    procedures: [],
    deceased: false,
    deathdate: null,
  };
}

async function add_parents_to_person(person_id) {
  const person = data["people"][person_id];
  if (!person || !person_has_no_parents(person)) return;

  const parent_data = await show_add_parents_dialog();
  if (!parent_data) return;

  if (data["people"][parent_data.mother_id]) {
    window.alert("Mother ID already exists in this family. Please use a unique ID.");
    return;
  }

  if (data["people"][parent_data.father_id]) {
    window.alert("Father ID already exists in this family. Please use a unique ID.");
    return;
  }

  data["people"][parent_data.mother_id] = build_parent_person(
    parent_data.mother_id,
    parent_data.mother_name,
    "Female"
  );
  data["people"][parent_data.father_id] = build_parent_person(
    parent_data.father_id,
    parent_data.father_name,
    "Male"
  );

  person.mother = parent_data.mother_id;
  person.father = parent_data.father_id;

  set_demographics_of_person(person_id);
  set_raw_data_of_person(person_id);
  display_pedigree();
}

function get_partner_ids_for_person(person_id) {
  const partners = [];

  for (const candidate_id in data["people"]) {
    const candidate = data["people"][candidate_id];
    if (candidate.mother == person_id && candidate.father) {
      if (!partners.includes(candidate.father)) partners.push(candidate.father);
    }
    if (candidate.father == person_id && candidate.mother) {
      if (!partners.includes(candidate.mother)) partners.push(candidate.mother);
    }
  }

  return partners;
}

function infer_partner_gender(person_gender) {
  if (person_gender == "Male") return "Female";
  if (person_gender == "Female") return "Male";
  return "Unknown";
}

function build_child_person(child_id, child_name, child_gender, child_birthdate) {
  return {
    id: child_id,
    name: child_name || child_id,
    demographics: { gender: child_gender || "Unknown" },
    mother: null,
    father: null,
    born: child_birthdate || null,
    diseases: [],
    procedures: [],
    deceased: false,
    deathdate: null,
  };
}

function assign_parent_links(child_person, current_person_id, current_person_gender, partner_id, partner_gender) {
  if (current_person_gender == "Male") {
    child_person.father = current_person_id;
    child_person.mother = partner_id;
    return;
  }
  if (current_person_gender == "Female") {
    child_person.mother = current_person_id;
    child_person.father = partner_id;
    return;
  }

  if (partner_gender == "Female") {
    child_person.mother = partner_id;
    child_person.father = current_person_id;
    return;
  }
  if (partner_gender == "Male") {
    child_person.mother = current_person_id;
    child_person.father = partner_id;
    return;
  }

  child_person.mother = current_person_id;
  child_person.father = partner_id;
}

function show_add_child_dialog(partner_ids) {
  return new Promise((resolve) => {
    const dialog = document.createElement("dialog");
    dialog.classList.add("edit-dialog");

    const form = document.createElement("form");
    form.classList.add("edit-dialog-form");
    form.method = "dialog";

    const title = document.createElement("h3");
    title.textContent = "Add Child";
    form.appendChild(title);

    const partner_row = document.createElement("label");
    partner_row.classList.add("edit-dialog-row");
    const partner_label = document.createElement("span");
    partner_label.textContent = "Partner ID";
    const partner_select = document.createElement("select");
    partner_select.name = "partner_id";

    const blank_partner_option = document.createElement("option");
    blank_partner_option.value = "";
    blank_partner_option.textContent = "Select partner";
    partner_select.appendChild(blank_partner_option);
    partner_ids.forEach((partner_id) => {
      const option = document.createElement("option");
      option.value = partner_id;
      option.textContent = partner_id;
      partner_select.appendChild(option);
    });
    const new_partner_option = document.createElement("option");
    new_partner_option.value = "__new_partner__";
    new_partner_option.textContent = "New Partner";
    partner_select.appendChild(new_partner_option);
    partner_row.appendChild(partner_label);
    partner_row.appendChild(partner_select);
    form.appendChild(partner_row);

    const new_partner_row = document.createElement("label");
    new_partner_row.classList.add("edit-dialog-row");
    new_partner_row.style.display = "none";
    const new_partner_label = document.createElement("span");
    new_partner_label.textContent = "New Partner ID";
    const new_partner_input = document.createElement("input");
    new_partner_input.type = "text";
    new_partner_input.name = "new_partner_id";
    new_partner_row.appendChild(new_partner_label);
    new_partner_row.appendChild(new_partner_input);
    form.appendChild(new_partner_row);

    const child_id_row = document.createElement("label");
    child_id_row.classList.add("edit-dialog-row");
    const child_id_label = document.createElement("span");
    child_id_label.textContent = "Child ID";
    const child_id_input = document.createElement("input");
    child_id_input.type = "text";
    child_id_input.name = "child_id";
    child_id_row.appendChild(child_id_label);
    child_id_row.appendChild(child_id_input);
    form.appendChild(child_id_row);

    const child_name_row = document.createElement("label");
    child_name_row.classList.add("edit-dialog-row");
    const child_name_label = document.createElement("span");
    child_name_label.textContent = "Child Name";
    const child_name_input = document.createElement("input");
    child_name_input.type = "text";
    child_name_input.name = "child_name";
    child_name_row.appendChild(child_name_label);
    child_name_row.appendChild(child_name_input);
    form.appendChild(child_name_row);

    const child_sex_row = document.createElement("label");
    child_sex_row.classList.add("edit-dialog-row");
    const child_sex_label = document.createElement("span");
    child_sex_label.textContent = "Child Sex (optional)";
    const child_sex_select = document.createElement("select");
    child_sex_select.name = "child_gender";
    ["Unknown", "Male", "Female"].forEach((value) => {
      const option = document.createElement("option");
      option.value = value;
      option.textContent = value;
      child_sex_select.appendChild(option);
    });
    child_sex_row.appendChild(child_sex_label);
    child_sex_row.appendChild(child_sex_select);
    form.appendChild(child_sex_row);

    const child_birthdate_row = document.createElement("label");
    child_birthdate_row.classList.add("edit-dialog-row");
    const child_birthdate_label = document.createElement("span");
    child_birthdate_label.textContent = "Child Birthdate (optional)";
    const child_birthdate_input = document.createElement("input");
    child_birthdate_input.type = "date";
    child_birthdate_input.name = "child_birthdate";
    child_birthdate_row.appendChild(child_birthdate_label);
    child_birthdate_row.appendChild(child_birthdate_input);
    form.appendChild(child_birthdate_row);

    const error_text = document.createElement("div");
    error_text.classList.add("edit-dialog-error");
    form.appendChild(error_text);

    const actions = document.createElement("div");
    actions.classList.add("edit-dialog-actions");

    const cancel_button = document.createElement("button");
    cancel_button.type = "button";
    cancel_button.textContent = "Cancel";

    const save_button = document.createElement("button");
    save_button.type = "button";
    save_button.textContent = "Add Child";

    actions.appendChild(cancel_button);
    actions.appendChild(save_button);
    form.appendChild(actions);
    dialog.appendChild(form);
    document.body.appendChild(dialog);

    function toggle_new_partner_visibility() {
      const using_new_partner = partner_select.value === "__new_partner__";
      new_partner_row.style.display = using_new_partner ? "grid" : "none";
      if (using_new_partner) new_partner_input.focus();
      else new_partner_input.value = "";
    }

    partner_select.addEventListener("change", toggle_new_partner_visibility);
    toggle_new_partner_visibility();

    save_button.addEventListener("click", function () {
      const using_new_partner = partner_select.value === "__new_partner__";
      const selected_partner_id = using_new_partner ? "" : partner_select.value;
      const typed_new_partner_id = using_new_partner ? new_partner_input.value.trim() : "";

      const result = {
        partner_id: selected_partner_id,
        new_partner_id: typed_new_partner_id,
        child_id: child_id_input.value.trim(),
        child_name: child_name_input.value.trim(),
        child_gender: child_sex_select.value,
        child_birthdate: child_birthdate_input.value,
      };

      if (!result.child_id) {
        error_text.textContent = "Child ID is required.";
        child_id_input.focus();
        return;
      }

      if (using_new_partner && !result.new_partner_id) {
        error_text.textContent = "New Partner ID is required.";
        new_partner_input.focus();
        return;
      }

      if (!using_new_partner && !result.partner_id) {
        error_text.textContent = "Please select a partner.";
        partner_select.focus();
        return;
      }

      dialog.close();
      dialog.remove();
      resolve(result);
    });

    cancel_button.addEventListener("click", function () {
      dialog.close();
      dialog.remove();
      resolve(null);
    });

    dialog.addEventListener("cancel", function () {
      dialog.remove();
      resolve(null);
    });

    dialog.showModal();
  });
}

async function add_child_to_person(person_id) {
  const person = data["people"][person_id];
  if (!person) return;

  const partner_ids = get_partner_ids_for_person(person_id);
  const child_data = await show_add_child_dialog(partner_ids);
  if (!child_data) return;

  if (data["people"][child_data.child_id]) {
    window.alert("Child ID already exists in this family. Please use a unique ID.");
    return;
  }

  const partner_id = child_data.new_partner_id || child_data.partner_id;
  if (!partner_id) {
    window.alert("Partner ID is required.");
    return;
  }

  let partner = data["people"][partner_id];
  if (child_data.new_partner_id) {
    if (data["people"][child_data.new_partner_id]) {
      window.alert("New partner ID already exists in this family. Please use a unique ID.");
      return;
    }
    const partner_gender = infer_partner_gender(person.demographics?.gender);
    data["people"][child_data.new_partner_id] = build_parent_person(
      child_data.new_partner_id,
      "",
      partner_gender
    );
    data["people"][child_data.new_partner_id].name = "";
    partner = data["people"][child_data.new_partner_id];
  }

  if (!partner) {
    window.alert("Selected partner was not found.");
    return;
  }

  const child_person = build_child_person(
    child_data.child_id,
    child_data.child_name,
    child_data.child_gender,
    child_data.child_birthdate
  );
  assign_parent_links(
    child_person,
    person_id,
    person.demographics?.gender,
    partner_id,
    partner.demographics?.gender
  );

  data["people"][child_data.child_id] = child_person;

  set_demographics_of_person(person_id);
  set_diagnoses_of_person(person_id);
  set_procedures_of_person(person_id);
  set_raw_data_of_person(person_id);
  display_pedigree();
}

function set_demographics_of_person(person_id) {
  const elem = document.getElementById("person_demographics");
  elem.innerHTML = "";

  const person = data["people"][person_id];

  if (is_pedigree_build_mode() && person_has_no_parents(person)) {
    const add_parents_button = document.createElement("button");
    add_parents_button.classList.add("add-parents-button", "edit-name-button");
    add_parents_button.type = "button";
    add_parents_button.textContent = "Add Parents";
    add_parents_button.addEventListener("click", function () {
      add_parents_to_person(person_id);
    });
    elem.appendChild(add_parents_button);
  }

  const name_row = document.createElement("div");
  name_row.classList.add("person-name-row");

  const h2 = document.createElement("h2");
  h2.textContent = data["people"][person_id]["name"];
  name_row.appendChild(h2);

  if (is_pedigree_build_mode()) {
    const name_actions = document.createElement("div");
    name_actions.classList.add("person-name-actions");
    const children = find_all_children(person_id) || [];
    const has_children = children.length > 0;

    const edit_name_button = document.createElement("button");
    edit_name_button.classList.add("edit-name-button");
    edit_name_button.type = "button";
    edit_name_button.title = "Edit Name";
    edit_name_button.innerHTML = "&#9998;";

    edit_name_button.addEventListener("click", function () {
      const current_name = data["people"][person_id]["name"] || "";
      const updated_name = window.prompt("Edit name", current_name);
      if (updated_name === null) return;

      const trimmed_name = updated_name.trim();
      if (!trimmed_name) return;

      data["people"][person_id]["name"] = trimmed_name;
      set_demographics_of_person(person_id);
      set_raw_data_of_person(person_id);
      display_pedigree();
    });

    name_actions.appendChild(edit_name_button);
    if (!has_children) {
      const delete_name_button = document.createElement("button");
      delete_name_button.classList.add("edit-name-button", "delete-name-button");
      delete_name_button.type = "button";
      delete_name_button.title = "Delete Person";
      delete_name_button.innerHTML = "&#128465;";
      delete_name_button.addEventListener("click", function () {
        delete_person_from_data(person_id);
      });
      name_actions.appendChild(delete_name_button);
    }

    name_row.appendChild(name_actions);
  }

  elem.appendChild(name_row);

  const table = document.createElement("table");
  table.classList.add("data-display-table");
  const thead = document.createElement("thead");
  const headerRow = document.createElement("tr");
  const demographics_header = document.createElement("th");
  demographics_header.colSpan = 2;

  const header_content = document.createElement("div");
  header_content.classList.add("section-header-content");

  const header_label = document.createElement("span");
  header_label.textContent = "Demographics";
  header_content.appendChild(header_label);

  if (is_pedigree_build_mode()) {
    const edit_demographics_button = document.createElement("button");
    edit_demographics_button.classList.add("edit-name-button");
    edit_demographics_button.type = "button";
    edit_demographics_button.title = "Edit Demographics";
    edit_demographics_button.innerHTML = "&#9998;";
    edit_demographics_button.addEventListener("click", function () {
      edit_demographics_of_person(person_id);
    });
    header_content.appendChild(edit_demographics_button);
  }

  demographics_header.appendChild(header_content);
  headerRow.appendChild(demographics_header);

  thead.appendChild(headerRow);
  table.appendChild(thead);
  const tbody = document.createElement("tbody");
  add_row_to_table(tbody, "ID", person_id);
  
  // Show life_status if it's Miscarriage, otherwise show Sex
  if (person["life_status"] == "Miscarriage") {
    add_row_to_table(tbody, "Life Status", "Miscarriage");
  } else {
    add_row_to_table(tbody, "Sex", person["demographics"]["gender"]);
  }

  add_row_to_table(tbody, "Birthdate", data["people"][person_id]["born"]);
  const deceased_state = get_deceased_state(data["people"][person_id]);
  add_row_to_table(tbody, "Deceased", deceased_state.isDeceased ? "true" : "false");
  if (deceased_state.isDeceased) add_row_to_table(tbody, "Deathdate", deceased_state.deathDate);
  add_row_to_table(tbody, "Individual Genetic Status", data["people"][person_id]["individual_genetic_status"]);
  add_row_to_table(tbody, "VUS Result", data["people"][person_id]["vus_result"]);
  add_row_to_table(tbody, "Pedigree Symbol", data["people"][person_id]["pedigree_symbol"]);
  add_row_to_table(tbody, "Mother", data["people"][person_id]["mother"]);
  add_row_to_table(tbody, "Father", data["people"][person_id]["father"]);
  table.appendChild(tbody);
  elem.appendChild(table);
}

function add_row_to_table(tbody, label, value) {
  if (value === null || value === undefined || value === "") return;

  const row = document.createElement("tr");
  const label_cell = document.createElement("td");
  label_cell.textContent = label;
  const value_cell = document.createElement("td");
  value_cell.textContent = value;
  row.appendChild(label_cell);
  row.appendChild(value_cell);
  tbody.appendChild(row);
}

function add_quadrant_row_to_table(tbody, label, quadrant_key, quadrant_config) {
  const name = quadrant_config?.name;
  if (!name) return;

  const row = document.createElement("tr");
  const label_cell = document.createElement("td");
  label_cell.textContent = label;

  const value_cell = document.createElement("td");
  const value_content = document.createElement("span");
  value_content.style.display = "inline-flex";
  value_content.style.alignItems = "center";
  value_content.style.gap = "6px";

  const color_picker = document.createElement("input");
  color_picker.type = "color";
  color_picker.className = "annotation-color-swatch quadrant-color-picker";
  color_picker.value = normalize_color_for_picker(quadrant_config.color);
  color_picker.title = `Change ${name} color`;
  color_picker.setAttribute("aria-label", `Color for ${name}`);
  color_picker.addEventListener("change", () => {
    quadrant_config.color = color_picker.value;
    annotations = annotations || {};
    annotations.quadrant_colors = {
      ...(annotations.quadrant_colors || {}),
      [quadrant_key]: color_picker.value,
    };
    display_pedigree();
    set_study_summary();
    record_change();
  });
  value_content.appendChild(color_picker);

  const name_span = document.createElement("span");
  name_span.textContent = name;
  value_content.appendChild(name_span);

  value_cell.appendChild(value_content);
  row.appendChild(label_cell);
  row.appendChild(value_cell);
  tbody.appendChild(row);
}

function normalize_color_for_picker(color) {
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d");
  if (!context) return "#000000";
  context.fillStyle = "#000000";
  context.fillStyle = color || "#000000";
  const normalized = context.fillStyle;
  if (/^#[0-9a-f]{6}$/i.test(normalized)) return normalized;
  const components = normalized.match(/^rgba?\((\d+),\s*(\d+),\s*(\d+)/i);
  if (!components) return "#000000";
  return `#${components.slice(1, 4).map((value) => Number(value).toString(16).padStart(2, "0")).join("")}`;
}

function format_last_updated(raw_value) {
  if (!raw_value) return null;
  const parsed_date = new Date(raw_value);
  if (isNaN(parsed_date)) return raw_value;
  return parsed_date.toLocaleDateString();
}

function create_color_swatch_container(colors) {
  if (!Array.isArray(colors) || colors.length === 0) return null;

  const unique_colors = [...new Set(colors.filter(Boolean))];
  if (unique_colors.length === 0) return null;

  const swatch_container = document.createElement("span");
  swatch_container.style.display = "inline-flex";
  swatch_container.style.gap = "6px";
  swatch_container.style.alignItems = "center";

  unique_colors.forEach((color) => {
    const swatch = document.createElement("span");
    swatch.style.display = "inline-block";
    swatch.style.width = "12px";
    swatch.style.height = "12px";
    swatch.style.border = "1px solid #333";
    swatch.style.backgroundColor = color;
    swatch.title = color;
    swatch_container.appendChild(swatch);
  });

  return swatch_container;
}

function create_clinical_heading(label, matching_quadrants) {
  const title = document.createElement("span");
  title.style.display = "inline-flex";
  title.style.alignItems = "center";
  title.style.gap = "6px";

  const swatches = create_color_swatch_container(
    matching_quadrants.map((quadrant) => quadrant.color)
  );
  if (swatches) title.appendChild(swatches);

  const names = matching_quadrants.map((quadrant) => quadrant.name);
  const suffix = names.length > 0 ? " (" + names.join(", ") + ")" : "";
  const text = document.createElement("span");
  text.textContent = label + suffix;
  title.appendChild(text);
  return title;
}

function set_diagnoses_of_person(person_id) {
  const elem = document.getElementById("person_diagnoses");
  elem.innerHTML = "";

  const diseases = data["people"][person_id]["diseases"];
  const show_header = is_pedigree_build_mode() || (diseases && diseases.length > 0);
  if (show_header) {
    const section_header = document.createElement("div");
    section_header.classList.add("section-title-row");

    const h2 = document.createElement("h2");
    h2.textContent = "Diagnoses";
    section_header.appendChild(h2);

    if (is_pedigree_build_mode()) {
      const add_button = document.createElement("button");
      add_button.classList.add("section-add-button");
      add_button.type = "button";
      add_button.title = "Add Diagnosis";
      add_button.textContent = "+";
      add_button.addEventListener("click", function () {
        add_diagnosis_to_person(person_id);
      });
      section_header.appendChild(add_button);
    }

    elem.appendChild(section_header);
  }

  if (diseases && diseases.length > 0) {
    diseases.forEach((disease, diagnosis_index) => {
      // Non-cancers are keyed by ICD code; cancers are displayed as topography:morphology.
      const code = disease.code;
      const topography = disease.topography;
      const morphology = disease.morphology;
      const cancer_identifier = [topography, morphology].filter(Boolean).join(":");
      const is_cancer_diagnosis = Boolean(cancer_identifier)
        || (disease.d_num && String(disease.d_num).startsWith("C"))
        || (code && code[0] === "C");
      const matching_quadrants = get_matching_quadrants(
        get_quadrant_abbreviations(disease), config?.quadrants
      );

     
      const table = document.createElement("table");
      table.classList.add("data-display-table");
      if (is_cancer_diagnosis) table.classList.add("cancer-diagnosis");
      const thead = document.createElement("thead");
      const headerRow = document.createElement("tr");
      const codeHeader = document.createElement("th");
      codeHeader.colSpan = 2;

      const header_content = document.createElement("div");
      header_content.classList.add("section-header-content");

      header_content.appendChild(create_clinical_heading(
        get_diagnosis_display_name(disease, is_cancer_diagnosis), matching_quadrants
      ));

      if (is_pedigree_build_mode()) {
        const header_actions = document.createElement("div");
        header_actions.classList.add("section-header-actions");

        const edit_button = document.createElement("button");
        edit_button.classList.add("edit-name-button");
        edit_button.type = "button";
        edit_button.title = "Edit Diagnosis";
        edit_button.innerHTML = "&#9998;";
        edit_button.addEventListener("click", function () {
          edit_diagnosis_of_person(person_id, diagnosis_index);
        });

        const delete_button = document.createElement("button");
        delete_button.classList.add("edit-name-button", "delete-name-button");
        delete_button.type = "button";
        delete_button.title = "Remove Diagnosis";
        delete_button.innerHTML = "&#128465;";
        delete_button.addEventListener("click", function () {
          remove_diagnosis_from_person(person_id, diagnosis_index);
        });

        header_actions.appendChild(edit_button);
        header_actions.appendChild(delete_button);
        header_content.appendChild(header_actions);
      }

      codeHeader.appendChild(header_content);
      headerRow.appendChild(codeHeader);
      thead.appendChild(headerRow);
      table.appendChild(thead);
      const tbody = document.createElement("tbody");
      for (const [label, value] of get_diagnosis_code_rows(disease, is_cancer_diagnosis)) {
        add_row_to_table(tbody, label, value);
      }
      if (is_cancer_diagnosis) {
        add_row_to_table(tbody, "Topography", topography);
        add_row_to_table(tbody, "Morphology", morphology);
      }
      add_row_to_table(tbody, "Age of Diagnosis", disease.age_of_diagnosis);
      add_row_to_table(tbody, "Date of Diagnosis", disease.date_of_diagnosis);
      add_row_to_table(tbody, "Laterality", disease.laterality);
      add_row_to_table(tbody, "D Num", disease.d_num);
      
      table.appendChild(tbody);
      elem.appendChild(table);
    });
  }
} 

function set_procedures_of_person(person_id) {
  const elem = document.getElementById("person_procedures");
  elem.innerHTML = "";

  const procedures = data["people"][person_id]["procedures"];
  const show_header = is_pedigree_build_mode() || (procedures && procedures.length > 0);
  if (show_header) {
    const section_header = document.createElement("div");
    section_header.classList.add("section-title-row");

    const h2 = document.createElement("h2");
    h2.textContent = "Procedures";
    section_header.appendChild(h2);

    if (is_pedigree_build_mode()) {
      const add_button = document.createElement("button");
      add_button.classList.add("section-add-button");
      add_button.type = "button";
      add_button.title = "Add Procedure";
      add_button.textContent = "+";
      add_button.addEventListener("click", function () {
        add_procedure_to_person(person_id);
      });
      section_header.appendChild(add_button);
    }

    elem.appendChild(section_header);
  }

  if (procedures && procedures.length > 0) {
    procedures.forEach((procedure, procedure_index) => {
      const code = procedure.code;

      const table = document.createElement("table");
      table.classList.add("data-display-table");
      if (procedure.abbr) table.classList.add("procedure-abbr");
      const thead = document.createElement("thead");
      const headerRow = document.createElement("tr");
      const codeHeader = document.createElement("th");
      codeHeader.colSpan = 2;

      const header_content = document.createElement("div");
      header_content.classList.add("section-header-content");

      const matching_quadrants = get_matching_quadrants(
        get_procedure_quadrant_abbreviations(procedure), config?.quadrants
      );
      header_content.appendChild(create_clinical_heading(
        get_procedure_display_name(procedure), matching_quadrants
      ));

      if (is_pedigree_build_mode()) {
        const header_actions = document.createElement("div");
        header_actions.classList.add("section-header-actions");

        const edit_button = document.createElement("button");
        edit_button.classList.add("edit-name-button");
        edit_button.type = "button";
        edit_button.title = "Edit Procedure";
        edit_button.innerHTML = "&#9998;";
        edit_button.addEventListener("click", function () {
          edit_procedure_of_person(person_id, procedure_index);
        });

        const delete_button = document.createElement("button");
        delete_button.classList.add("edit-name-button", "delete-name-button");
        delete_button.type = "button";
        delete_button.title = "Remove Procedure";
        delete_button.innerHTML = "&#128465;";
        delete_button.addEventListener("click", function () {
          remove_procedure_from_person(person_id, procedure_index);
        });

        header_actions.appendChild(edit_button);
        header_actions.appendChild(delete_button);
        header_content.appendChild(header_actions);
      }

      codeHeader.appendChild(header_content);
      headerRow.appendChild(codeHeader);
      thead.appendChild(headerRow);
      table.appendChild(thead);
      const tbody = document.createElement("tbody");
      add_row_to_table(tbody, "Code", code);
      add_row_to_table(tbody, "Shorthand", procedure.shorthand);
      add_row_to_table(tbody, "Date of Procedure", procedure.date_of_procedure);
      add_row_to_table(tbody, "Procedure #", procedure.proc_num);

      table.appendChild(tbody);
      elem.appendChild(table);
    });
  }

  if (is_pedigree_build_mode()) {
    const add_child_button = document.createElement("button");
    add_child_button.classList.add("add-child-button", "edit-name-button");
    add_child_button.type = "button";
    add_child_button.textContent = "Add Child";
    add_child_button.addEventListener("click", function () {
      add_child_to_person(person_id);
    });
    elem.appendChild(add_child_button);
  }
} 

function set_details_of_person(person_id) {
  const person_elem = document.getElementsByClassName("person-display-section");
  person_elem[0].style.display = "block";

  set_demographics_of_person(person_id);
  set_diagnoses_of_person(person_id);
  set_procedures_of_person(person_id);

  set_raw_data_of_person(person_id);
}

function add_clicking_to_element(el, person_id) {
  let suppress_next_context_menu = false;

  el.addEventListener("mousedown", (e) => {
    let selectedValue = current_action_mode;
    suppress_next_context_menu = false;
    const is_annotation_mode = selectedValue.startsWith("annotation-");
    const has_modifier = e.shiftKey || e.ctrlKey;
    if (is_annotation_mode || (selectedValue === "details" && has_modifier)) {
      suppress_next_context_menu = e.ctrlKey;
      selectedValue = e.ctrlKey ? "free" : e.shiftKey ? "slide" : "details";
      e.stopPropagation();
      if (has_modifier) e.preventDefault();
      if (is_annotation_mode) clear_pending_line();
    }

    if (selectedValue == "details") {
      set_study_summary();
      set_details_of_person(person_id);

    } else if (selectedValue == "free") {
      start_free_move(e, el);
    } else if (selectedValue == "slide") {
      start_slide_move(e, el);
    }
  });

  el.addEventListener("contextmenu", (e) => {
    if (!suppress_next_context_menu) return;
    e.preventDefault();
    suppress_next_context_menu = false;
  });
}

function draw_male(person_id) {
  if (!data["people"][person_id]) return;
  let person = data["people"][person_id];

  let center = get_center(person);
  person.x = center.x;
  person.y = center.y;

  const el = draw_square(
    config.size,
    center.x - config.size / 2,
    center.y - config.size / 2,
    config.default_color || "lightgrey"
  );

  el.setAttributeNS(null, "id", person_id);
  el.setAttributeNS(null, "name", person_id);
  el.setAttributeNS(null, "sex", "Male");

  if (has_clinical_entries(person)) el.setAttributeNS(null, "stroke-width", "3");
  else el.setAttributeNS(null, "stroke-width", "1");

  if (person.placeholder) el.setAttributeNS(null, "fill", "White");

  people_drawn.push(person_id);

  add_clicking_to_element(el, person_id);

  if (!data["people"][person_id].placeholder) {
    draw_name(center, person_id);
    draw_pedigree_symbol(center, person_id);
    draw_born_and_deceased(center, person_id);
    draw_highlighted_diseases(center, person_id);
  }
}

function draw_female(person_id) {
  if (!data["people"][person_id]) return;
  let person = data["people"][person_id];

  let center = get_center(person);
  person.x = center.x;
  person.y = center.y;

  const el = draw_circle(config.size, center.x, center.y);
  el.setAttributeNS(null, "id", person_id);
  el.setAttributeNS(null, "name", person_id);
  el.setAttributeNS(null, "sex", "Female");

  if (has_clinical_entries(person)) el.setAttributeNS(null, "stroke-width", "3");
  else el.setAttributeNS(null, "stroke-width", "1");

  if (person.placeholder) el.setAttributeNS(null, "fill", "White");

  people_drawn.push(person_id);
  add_clicking_to_element(el, person_id);

  if (!data["people"][person_id].placeholder) {
    draw_name(center, person_id);
    draw_pedigree_symbol(center, person_id);
    draw_born_and_deceased(center, person_id);
    draw_highlighted_diseases(center, person_id);
  }

}

function draw_pregnancy_triangle(person_id) {
  const person = data["people"][person_id];
  const center = get_center(person);
  const { x, y } = center;
  person.x = x;
  person.y = y;

  const s = config.size / 2;
  const el = draw_triangle(x, y - s, x - s, y, x + s, y);
  el.setAttributeNS(null, "id", person_id);
  el.setAttributeNS(null, "name", person_id);
  el.setAttributeNS(null, "sex", person.life_status);
  el.setAttributeNS(null, "cx", x);
  el.setAttributeNS(null, "cy", y);
  el.setAttributeNS(null, "fill", config.default_color || "lightblue");

  if (has_clinical_entries(person)) el.setAttributeNS(null, "stroke-width", "3");
  else el.setAttributeNS(null, "stroke-width", "1");

  people_drawn.push(person_id);
  add_clicking_to_element(el, person_id);

  if (!person.placeholder) {
    draw_name(center, person_id);
    if (person.life_status === "Abortion") {
      draw_pedigree_symbol(center, person_id);
      draw_born_and_deceased(center, person_id);
      draw_highlighted_diseases(center, person_id);
    }
  }
}

function draw_unknown(person_id) {
  if (!data["people"][person_id]) return;
  let person = data["people"][person_id];

  let center = get_center(person);
  person.x = center.x;
  person.y = center.y;

  let x = person.x;
  let y = person.y;
  let s = config.size;

  const el = draw_diamond(config.size, center.x, center.y);
  el.setAttributeNS(null, "id", person_id);
  el.setAttributeNS(null, "name", person_id);
  el.setAttributeNS(null, "sex", "Unknown");
  el.setAttributeNS(null, "cx", center.x);
  el.setAttributeNS(null, "cy", center.y);

  if (has_clinical_entries(person)) el.setAttributeNS(null, "stroke-width", "3");
  else el.setAttributeNS(null, "stroke-width", "1");

  if (person.placeholder) el.setAttributeNS(null, "fill", "White");

  people_drawn.push(person_id);
  add_clicking_to_element(el, person_id);

  if (!data["people"][person_id].placeholder) {
    draw_name(center, person_id);
    draw_born_and_deceased(center, person_id);
    draw_highlighted_diseases(center, person_id);
  }

}

function draw_slash(person_id, triangle) {
  const { x, y } = data["people"][person_id];
  // The triangle sits above its anchor, so center the slash higher.
  const offset = triangle ? config.size / 4 : 0;
  const reach = config.size / 2 - offset + 5;
  const slash_elem = draw_line(
    x - reach,
    y - offset + reach,
    x + reach,
    y - offset - reach
  );
  slash_elem.setAttributeNS(null, "id", person_id);
}

function draw_outcome_label(person_id, text) {
  const { x, y } = data["people"][person_id];
  const label = draw_label(text, x, y);
  label.setAttribute("id", person_id);
  label.setAttribute("dominant-baseline", "central");
  label.setAttribute("font-weight", "bold");
  label.setAttribute("paint-order", "stroke");
  label.setAttribute("stroke", "white");
  label.setAttribute("stroke-width", "3");
  label.setAttribute("pointer-events", "none");
}

function has_clinical_entries(person) {
  const diagnosis_count = person?.diseases?.length || 0;
  const procedure_count = person?.procedures?.length || 0;
  return diagnosis_count > 0 || procedure_count > 0;
}

function draw_connector(person_id, mother_id, father_id) {
  const person = data["people"][person_id];
  const mother = data["people"][mother_id];
  const father = data["people"][father_id];

  if (mother && father) {
    let child_loc = get_center(person);

    let mother_loc = get_center(mother);
    let father_loc = get_center(father);

    if ( Number.isNaN(mother_loc.x) || Number.isNaN(mother_loc.y) || Number.isNaN(father_loc.x) || Number.isNaN(father_loc.y) ) {
      return;
    }


    const child_ys = Object.values(data["people"])
      .filter((p) => p.mother == mother_id && p.father == father_id && p.gen != null && p.loc != null)
      .map((p) => get_center(p).y);
    const bar_y = sibship_bar_y((mother_loc.y + father_loc.y) / 2, child_ys);
    const group = multiple_birth_by_person.get(person_id);
    const group_people = group && Object.fromEntries(
      group.members.map((id) => [id, get_center(data["people"][id])])
    );
    const geometry = group && multiple_birth_geometry(group, group_people, config.size, bar_y);

    draw_line_top_of_child(child_loc, person_id, bar_y, geometry?.junction);
    draw_line_between_parents(mother_loc, father_loc, mother_id, father_id);
    draw_line_connecting_parents_down(
      mother_loc,
      father_loc,
      mother_id,
      father_id,
      bar_y
    );
    if (geometry && group.members[0] === person_id) draw_multiple_birth_markers(group, geometry);
    draw_line_child_to_parents(
      child_loc,
      mother_loc,
      father_loc,
      person_id,
      mother_id,
      father_id,
      bar_y,
      geometry?.anchor[0]
    );
    //    console.log(person_id + ":" + mother_id + "," +    father_id);
  }
}

// Half a row below the parents, but raised to stay above any child dragged higher than that.
export function sibship_bar_y(parents_y, child_ys) {
  let bar_y = parents_y + config.v_spacing / 2;
  for (const y of child_ys) bar_y = Math.min(bar_y, y - config.size);
  return Math.max(bar_y, parents_y + config.size / 4);
}

function draw_line_child_to_parents(
  child_loc,
  mother_loc,
  father_loc,
  person_id,
  mother_id,
  father_id,
  bar_y,
  group_x
) {
  //  const x1 = mother_loc.x + config.h_spacing;
  const x1 = (mother_loc.x + father_loc.x) / 2;
  const y1 = bar_y;

  const x2 = group_x ?? child_loc.x;
  const y2 = y1;

  let elem = draw_line(x1, y1, x2, y2);
  elem.setAttributeNS(null, "stroke-width", "2");
  elem.setAttributeNS(null, "child_id", person_id);
  elem.setAttributeNS(null, "c_mother_id", mother_id);
  elem.setAttributeNS(null, "c_father_id", father_id);
}

// Vertical line from the child up (or down) to its parents' horizontal sibship line at bar_y.
function draw_line_top_of_child(child_loc, person_id, bar_y, junction) {
  let elem = draw_line(child_loc.x, child_loc.y, junction?.[0] ?? child_loc.x, junction?.[1] ?? bar_y);
  elem.setAttributeNS(null, "id", person_id);
  elem.setAttributeNS(null, "stub_id", person_id);
  elem.setAttributeNS(null, "stroke-width", "2");
  if (adoption_notation(data.people[person_id]?.adoption).connector === "dotted") {
    elem.setAttribute("stroke-dasharray", "4 3");
  }
}

function draw_multiple_birth_markers(group, geometry) {
  const mark = (elem, part) => {
    elem.setAttribute("data-multiple-birth-group", group.key);
    elem.setAttribute("data-multiple-birth-part", part);
    elem.setAttribute("data-multiple-birth-type", group.kind);
  };
  const stem = draw_line(...geometry.anchor, ...geometry.junction);
  stem.setAttribute("stroke-width", "2");
  mark(stem, "stem");
  if (group.kind === "identical") {
    const crossbar = draw_line(...geometry.crossbar[0], ...geometry.crossbar[1]);
    crossbar.setAttribute("stroke-width", "2");
    mark(crossbar, "crossbar");
  } else if (group.kind === "unknown") {
    const question = draw_label("?", ...geometry.question);
    question.setAttribute("font-size", Math.max(12, config.size * 0.4));
    mark(question, "question");
  }
}

function draw_line_between_parents(
  mother_loc,
  father_loc,
  mother_id,
  father_id
) {
  let elem = draw_line(mother_loc.x, mother_loc.y, father_loc.x, father_loc.y);
  elem.setAttributeNS(null, "stroke-width", "2");
  elem.setAttributeNS(null, "mother_id", mother_id);
  elem.setAttributeNS(null, "father_id", father_id);

  const key = partnership_key(mother_id, father_id);
  if (divorced_partnerships.has(key) && !divorce_notation_drawn.has(key)) {
    divorce_notation_drawn.add(key);
    draw_divorce_slashes(mother_id, father_id);
  }
}

function draw_divorce_slashes(mother_id, father_id) {
  const mother = data.people[mother_id];
  const father = data.people[father_id];
  for (const segment of get_divorce_slash_segments(mother, father, config.size)) {
    const mark = draw_line(...segment);
    mark.setAttribute("mother_id", mother_id);
    mark.setAttribute("father_id", father_id);
    mark.setAttribute("data-divorce-mark", "true");
    mark.setAttribute("stroke-width", "2");
    mark.setAttribute("pointer-events", "none");
  }
}

function draw_line_connecting_parents_down(
  mother_loc,
  father_loc,
  mother_id,
  father_id,
  bar_y
) {
  const x = (mother_loc.x + father_loc.x) / 2;
  //  const x = mother_loc.x + config.h_spacing;
  const y1 = (mother_loc.y + father_loc.y) / 2;
  const y2 = bar_y;
  let elem = draw_line(x, y1, x, y2);
  elem.setAttributeNS(null, "stroke-width", "2");
  elem.setAttributeNS(null, "p_mother_id", mother_id);
  elem.setAttributeNS(null, "p_father_id", father_id);
}

// Baseline of the first label line under a person's symbol.
function label_top(center, person_id) {
  const bracket_spacing = adoption_notation(data.people[person_id]?.adoption).bracket ? 4 : 0;
  return center.y + config.size / 2 + config.v_padding / 2 + bracket_spacing;
}

function draw_name(center, person_id) {
  const loc_x = center.x;
  const loc_y = label_top(center, person_id);

  //  if (data["people"][person_id] && data["people"][person_id].name) {
  //    text = data["people"][person_id].name;
  //  }
  const id_elem = draw_label(person_id, loc_x, loc_y);
  id_elem.setAttribute("id", person_id);

  let name = data["people"][person_id]["name"];
  if (name && name != "Unknown") {
    const elem = draw_label(name, loc_x, loc_y + 14);
    elem.setAttribute("id", person_id);
  }
}

function draw_born_and_deceased(center, person_id) {
  let born = data["people"][person_id]["born"];

  const deceased_state = get_deceased_state(data["people"][person_id]);
  const deceased = deceased_state.isDeceased ? deceased_state.deathDate : null;

  let born_deceased = null;
  if (born && !deceased) {
    born_deceased = "b. " + born;
  } else if (born && deceased) {
    born_deceased = born + "-" + deceased;
  } else if (!born && deceased) {
    born_deceased = "d. " + deceased;
  }

  if (born_deceased) {
    const loc_x = center.x;
    const loc_y = label_top(center, person_id) + config.v_padding;
    const elem = draw_label(born_deceased, loc_x , loc_y );
    if (born_deceased.length > 15) {
      elem.setAttribute("font-size", 10);
    }
    elem.setAttribute("id", person_id);

  }

}

function draw_highlighted_diseases(center, person_id) {
  const highlighted_diseases = config?.highlighted_diseases;
  if (!Array.isArray(highlighted_diseases) || highlighted_diseases.length === 0) return;

  const person = data["people"][person_id];
  const matches = (person?.diseases || [])
    .map((disease) => disease.abbr)
    .filter((abbr) => highlighted_diseases.includes(abbr));
  if (matches.length === 0) return;

  const loc_x = center.x;
  const loc_y = label_top(center, person_id) + config.v_padding + 14;
  const elem = draw_label(matches.join(", "), loc_x, loc_y);
  elem.setAttribute("id", person_id);
}

function draw_pedigree_symbol(center, person_id) {
  const pedigree_symbol = data["people"][person_id]["pedigree_symbol"];
  if (pedigree_symbol) {
    const loc_x = center.x + 8;  // just enough to knock it off the centerline
    const loc_y = center.y - config.size / 2 - 8;
    const elem = draw_label(pedigree_symbol, loc_x , loc_y );
    elem.setAttribute("text-anchor", "left");
    elem.setAttribute("id", person_id);
  }
}

function draw_label(text, x, y) {
  var textElem = document.createElementNS(svgns, "text");
  textElem.setAttribute("x", x);
  textElem.setAttribute("y", y);
  textElem.setAttribute("font-size", 12);
  textElem.setAttribute("font-family", "Arial, Helvetica, sans-serif");
  textElem.setAttribute("text-anchor", "middle");
  textElem.setAttribute("fill", "black");
  textElem.setAttribute("stroke-width", "1");
  increment++;
  textElem.textContent = text;

  var svg = document.getElementById("svg");
  svg.appendChild(textElem);
  return textElem;
}

function draw_svg_header_info() {
  const study_name = config.study_name || data.general?.study;
  const proband_id = data.general?.proband;
  const proband_name = proband_id ? data["people"]?.[proband_id]?.name : null;
  const proband_label = [proband_id, proband_name].filter(Boolean).join(" - ");
  const family_classification = data.general?.family_classification;
  const family_genetic_status = data.general?.family_genetic_status;
  const last_updated = format_last_updated(data.general?.data_pulled_dtm || data.general?.last_updated);
  const locations_updated_at = format_last_updated(annotations?.updated_at);
  const locations_updated_by = annotations?.updated_by;
  const locations_updated_label = locations_updated_at && "Locations Updated on " + locations_updated_at + (locations_updated_by ? " by " + locations_updated_by : "");

  const lines = [
    study_name,
    proband_label && "Proband: " + proband_label,
    family_classification && "Family Classification: " + family_classification,
    family_genetic_status && "Family Genetic Status: " + family_genetic_status,
    last_updated && "Last Updated: " + last_updated,
    locations_updated_label,
  ].filter(Boolean);

  // Anchor to the canvas's current left/top edge so the header stays pinned to
  // the corner even after the viewBox has been expanded to fit saved positions.
  const svgElem = document.getElementById("svg");
  const [view_min_x, view_min_y] = (svgElem?.getAttribute("viewBox") || "0 0").split(" ").map(Number);
  const start_x = view_min_x + 10;
  const line_height = 16;

  lines.forEach((line, index) => {
    const elem = draw_label(line, start_x, view_min_y + 16 + index * line_height);
    elem.setAttribute("text-anchor", "start");
    if (index === 0) elem.setAttribute("font-weight", "bold");
  });
}

/////////////////////////

function draw_rectangle(width, height, x, y) {
  let rectElem = document.createElementNS(svgns, "rect");
  rectElem.setAttribute("width", width);
  rectElem.setAttribute("height", height);
  rectElem.setAttribute("x", x);
  rectElem.setAttribute("y", y);
  rectElem.setAttribute("stroke-width", "1");

  var svg = document.getElementById("svg");
  svg.appendChild(rectElem);

  return rectElem;
}

function draw_square(size, x, y, color) {
  let rectElem = document.createElementNS(svgns, "rect");
  rectElem.setAttribute("width", size);
  rectElem.setAttribute("height", size);
  rectElem.setAttribute("x", x);
  rectElem.setAttribute("y", y);
  rectElem.setAttribute("stroke-width", "1");
  rectElem.setAttribute("fill", color);

  var svg = document.getElementById("svg");
  svg.appendChild(rectElem);

  return rectElem;
}

function draw_circle(radius, x, y) {
  let circleElem = document.createElementNS(svgns, "circle");
  circleElem.setAttribute("r", radius / 2);
  circleElem.setAttribute("cx", x);
  circleElem.setAttribute("cy", y);
  circleElem.setAttribute("stroke-width", "1");

  var svg = document.getElementById("svg");
  svg.appendChild(circleElem);

  return circleElem;
}

function draw_diamond(s, x, y) {
  let points = "";
  points += x + "," + (y - s / 2) + " ";
  points += x + s / 2 + "," + y + " ";
  points += x + "," + (y + s / 2) + " ";
  points += x - s / 2 + "," + y;


  let diamondElem = document.createElementNS(svgns, "polygon");
  diamondElem.setAttribute("points", points);
  diamondElem.setAttribute("stroke-width", "1");

  var svg = document.getElementById("svg");
  svg.appendChild(diamondElem);

  return diamondElem;
}

function draw_triangle(x1, y1, x2, y2, x3, y3) {
  let points = "";
  points += x1 + "," + y1 + " ";
  points += x2 + "," + y2 + " ";
  points += x3 + "," + y3;


  let triangleElem = document.createElementNS(svgns, "polygon");
  triangleElem.setAttribute("points", points);
  triangleElem.setAttribute("stroke-width", "1");
  triangleElem.setAttribute("fill", "black");
  triangleElem.setAttribute("cx", x1);
  triangleElem.setAttribute("cy", y1);

  var svg = document.getElementById("svg");
  svg.appendChild(triangleElem);

  return triangleElem;
}

function draw_line(x1, y1, x2, y2) {
  let lineElem = document.createElementNS(svgns, "line");
  lineElem.setAttribute("x1", x1);
  lineElem.setAttribute("y1", y1);
  lineElem.setAttribute("x2", x2);
  lineElem.setAttribute("y2", y2);
  lineElem.setAttribute("stroke-width", "1");

  var svg = document.getElementById("svg");
  svg.appendChild(lineElem);

  return lineElem;
}

function draw_arrow(x1, y1, x2, y2, color = "#000000") {
  const arrow_elem = draw_line(x1, y1, x2, y2);
  arrow_elem.setAttribute("stroke", color);
  const marker_id = add_annotation_arrow_marker(document.getElementById("svg"), color);
  arrow_elem.setAttribute("marker-end", `url(#${marker_id})`);
  return arrow_elem;
}

/////. Helper functions /////

export function set_other_alert(person_id, message) {
  other_alerts[person_id] = message;
}

///
// Quadrants

function draw_quadrants_male(person_id) {

  const size = config.size / 2;
  const center_x = data["people"][person_id].x;
  const center_y = data["people"][person_id].y;
  const flags = get_person_quadrant_flags(data["people"][person_id]);

  if (flags[0]) {
    const el = draw_square(size, center_x, center_y - size, config.quadrants?.top_right?.color || "grey");
    el.setAttributeNS(null, "id", person_id);
    el.setAttributeNS(null, "pointer-events", "none");
    el.setAttributeNS(null, "stroke-width", "2");
    el.setAttributeNS(null, "is_decoration", "true");
  }
  if (flags[1]) {
    const el = draw_square(size, center_x - size, center_y -size, config.quadrants?.top_left?.color || "grey");
    el.setAttributeNS(null, "id", person_id);
    el.setAttributeNS(null, "pointer-events", "none");
    el.setAttributeNS(null, "stroke-width", "2");
    el.setAttributeNS(null, "is_decoration", "true");
  }
  if (flags[3]) {
    const el = draw_square(size, center_x, center_y, config.quadrants?.bottom_right?.color || "grey");
    el.setAttributeNS(null, "id", person_id);
    el.setAttributeNS(null, "pointer-events", "none");
    el.setAttributeNS(null, "stroke-width", "2");
    el.setAttributeNS(null, "is_decoration", "true");
  }
  if (flags[2]) {
    const el = draw_square(size, center_x - size, center_y, config.quadrants?.bottom_left?.color || "grey");
    el.setAttributeNS(null, "id", person_id);
    el.setAttributeNS(null, "pointer-events", "none");
    el.setAttributeNS(null, "stroke-width", "2");
    el.setAttributeNS(null, "is_decoration", "true");
  }
}

function draw_quadrants_female(person_id) {
  let el;
  const size = config.size / 2;
  const center_x = data["people"][person_id].x;
  const center_y = data["people"][person_id].y;
  const flags = get_person_quadrant_flags(data["people"][person_id]);

  if (flags[0]) { el = draw_arc_90(person_id, center_x, center_y, size, "tr", config.quadrants?.top_right?.color || "grey"); }
  if (flags[1]) { el = draw_arc_90(person_id, center_x, center_y, size, "tl", config.quadrants?.top_left?.color || "grey"); }
  if (flags[2]) { el = draw_arc_90(person_id, center_x, center_y, size, "bl", config.quadrants?.bottom_left?.color || "grey"); }
  if (flags[3]) { el = draw_arc_90(person_id, center_x, center_y, size, "br", config.quadrants?.bottom_right?.color || "grey"); }
  if (el) {

  }
}

function draw_arc_90(person_id, center_x, center_y, radius, quadrant, color) {
  
  let path = "M " + center_x + " " + center_y + " ";
  if (quadrant == "tr") {
    path += "L " + (center_x + radius) + " " + center_y + " ";
    path += "A " + radius + " " + radius + " 0 0 0 " + (center_x) + " " + (center_y - radius);
  } else if (quadrant == "tl") {
    path += "L " + (center_x - radius) + " " + center_y + " ";
    path += "A " + radius + " " + radius + " 1 0 1 " + (center_x) + " " + (center_y - radius);
  } else if (quadrant == "bl") {
    path += "L " + (center_x - radius) + " " + center_y + " ";
    path += "A " + radius + " " + radius + " 0 0 0 " + (center_x) + " " + (center_y + radius);
  } else if (quadrant == "br") {
    path += "L " + (center_x + radius) + " " + center_y + " ";
    path += "A " + radius + " " + radius + " 1 0 1 " + (center_x) + " " + (center_y + radius);
  }
  path += " L " + center_x + " " + center_y + " Z";


  let el = document.createElementNS(svgns, "path");
  el.setAttributeNS(null, "d", path);
  el.setAttributeNS(null, "stroke-width", "2");
  el.setAttributeNS(null, "id", person_id);
  el.setAttributeNS(null, "name", person_id);
  el.setAttributeNS(null, "fill", color);
  el.setAttributeNS(null, "pointer-events", "none");

  var svg = document.getElementById("svg");
  svg.appendChild(el);

  return el;

}


function draw_quadrants_unknown(person_id) {
}


/////////////////////