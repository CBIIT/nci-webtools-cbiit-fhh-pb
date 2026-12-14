# Frontend Build Process

## Overview

The frontend supports both local Flask development and static deployment with dynamic API Gateway integration. The build system automatically configures API endpoints based on your deployment environment.

## Local Development

To run the Flask application locally for development:

```bash
python web.py
```

This serves the application with local API routes for development and testing.

The pedigree canvas has a fixed left edge. **Free** and **Slide** movement
stop at that edge; the other edges can still expand. A saved drawing that
extends left of the edge is shifted right as a whole, including its annotations.
The saved file is not changed unless you save the layout.

## Text annotations

Choose **Text**, a color, and a font size, then click the pedigree to type.
The live SVG text is the preview, so its appearance stays the same when you
finish with **Enter**. **Escape** cancels the edit. The editor follows the
pedigree zoom.

Select existing text to change its size, or double-click to edit its wording.
Each annotation keeps its own size when saved or exported. Older annotations
without a size retain their previous default appearance.

## Quadrant assignments

The four positions of `quad_abbrs` represent top right, top left, bottom left,
and bottom right. Both diagnoses and procedures can contribute to the same
person's quadrant colors and show matching color swatches in the details panel.
For older procedures, a semicolon-delimited `abbr` supplies the positions;
plain-text procedure abbreviations remain labels only.

Procedure headings use the abbreviation when present, otherwise the
description. Older records and manually added procedures may store that
description as `shorthand`. If neither is available, the heading says
`Procedure`; the code remains in the details.

Diagnosis headings follow the same rule: the abbreviation when present,
otherwise the cancer topography and morphology names, otherwise the
description (or legacy `shorthand`). If none is available, the heading says
`Diagnosis`; codes remain in the details. Cancer records show a separate code
alongside the coding value when both are present and differ. The processor's
`NOTITLE` placeholder is treated as blank for both diagnoses and procedures.

Across study configurations, the default colors are blue for top right, red
for top left, yellow for bottom left, and purple for bottom right. Saved
family-specific color choices continue to override these defaults.

Fanconi Anemia (FA) uses Transplant in the top right, Solid Tumors in the top
left, Hematological Malignancy in the bottom left, and FANS in the bottom right.

## Multiple-birth notation

The pedigree uses each person's `multiple_birth_type` together with recorded
parentage and birth date to associate multiple-birth siblings. Identical twins
have a bar between their branches; fraternal twins have no bar; twins of unknown
type have a `?`. Triplets share a junction with three branches. A shared
birthday alone does not mark a multiple birth. Incomplete or ambiguous groups
are reported in the alerts instead of being paired automatically.

Multiple-birth siblings are kept together when laid out or dragged. If an
existing saved layout separates them, the app displays an unsaved adjustment
and enables Undo and Save; the stored annotation is unchanged until Save is clicked.

## Adoption notation

The pedigree uses each person's recorded `adoption` value. Adopted-in and
adopted-out people are shown with brackets around their symbol; the adopted-in
child connector is dotted, while adopted-out connectors remain solid. A
confirmed adoption with an unspecified direction (`Yes` or `Yes (QC)`) is
bracketed with a `?`. An unknown adoption status (`Don't Know`) also has
brackets and a `?`; the question mark indicates that adoption itself is
uncertain. The `?` appears on the child connector, or beside the symbol when no
parent connector is available. Adoption by a relative is not inferred because
the data has no separate adoptive-parent relationship.

## Generation rows

Automatic layout follows recorded parent and partner links. If a parent lands
on or below a child's row and the numbered subject IDs indicate a link that
skips a generation, the layout tries the numbered rows. It uses that layout
only if every drawn parent stays above their children. Saved positions still
take precedence; use **Reset** to recalculate the automatic layout.

An isolated generation-10 or generation-12 couple can appear beside an
already established row of the same generation. It is labeled **Not connected
to proband** and has no connector to the main tree.

## Pregnancy outcome notation

Miscarriage and abortion both use a triangle regardless of recorded sex.
Miscarriage triangles are unslashed, and abortion triangles are always slashed.
Stillbirths keep the usual square, circle, or diamond with `SB` in the center.
Stillbirths and other records use the recorded deceased status to determine
whether to draw a slash.

## Partnership notation

The pedigree draws double slashes across partner lines for recorded Divorced
or Separated status. For a known blood-relative/non-relative pair, the
non-relative partner's marital status identifies the relationship status.
Where status is not recorded, the partnership with the clearly youngest child
is treated as Married and other partnerships as Divorced. If child dates are
missing or ambiguous, no inferred slash is drawn. Multiple-partner cases with
no partner connected to the proband through recorded parentage are left
unmarked.

## Building for Deployment

### Basic Build

```bash
python build.py
```

### Build with API Gateway Integration

```bash
# Build with specific API Gateway URL
python build.py --api-url "https://abc123.execute-api.us-east-1.amazonaws.com/api" --tier dev

# Build for specific tier (auto-detects API Gateway URL)
python build.py --tier qa
```

### Build Script Options

| Option      | Description                                       | Example                                                              |
| ----------- | ------------------------------------------------- | -------------------------------------------------------------------- |
| `--api-url` | API Gateway base URL to inject into configuration | `--api-url "https://abc123.execute-api.us-east-1.amazonaws.com/api"` |
| `--tier`    | Deployment tier (dev, qa, prod)                   | `--tier dev`                                                         |

## Build Process

The build script performs the following steps:

1. **Clean Build Directory**: Creates/cleans the `build/` directory
2. **Copy Static Assets**: Copies all CSS and JS files to `build/static/`
3. **Copy & Configure**: Copies config files and injects API Gateway URL if provided
4. **Process Templates**: Replaces Jinja2 `url_for()` calls with static paths
5. **Output Ready Assets**: Generates deployment-ready files in `build/`

## API Gateway Integration

### How It Works

The system dynamically configures API endpoints through configuration:

1. **Configuration Loading**: App loads `config/lfss.json` at startup
2. **API Initialization**: `initializeApiConfig()` reads the `api.baseUrl` setting
3. **Dynamic URLs**: All API calls use `buildApiUrl()` to construct complete URLs
4. **Fallback**: Falls back to relative paths for local development

### Route Mappings

| Local Flask Route                | API Gateway Endpoint              |
| -------------------------------- | --------------------------------- |
| `/list_of_families`              | `/families`                       |
| `/family/{family_id}`            | `/families/{family_id}`           |
| `/annotations/{family_id}`       | `/annotations/{family_id}`        |
| `/write_annotations/{family_id}` | `/annotations/{family_id}` (POST) |

### Configuration Format

```json
{
  "api": {
    "baseUrl": "https://abc123.execute-api.us-east-1.amazonaws.com/api"
  },
  "style": "compact"
  // ... other configuration
}
```

## Deployment Methods

### Option 1: GitHub Actions - Full Stack (Recommended)

Use the **"Deploy Full Stack"** workflow:

- ✅ Deploys API Gateway first
- ✅ Automatically captures API Gateway URL
- ✅ Builds frontend with correct API configuration
- ✅ Deploys to S3 and invalidates CloudFront

### Option 2: GitHub Actions - Individual Components

1. **Deploy API Gateway** workflow
2. **Deploy Frontend** workflow (auto-detects API Gateway URL)

### Option 3: Manual Deployment

```bash
# 1. Build with API Gateway URL
cd frontend
python build.py --api-url "$(aws cloudformation describe-stacks \
  --stack-name "dev-fhhpb-api-gateway" \
  --query "Stacks[0].Outputs[?OutputKey=='ApiGatewayUrl'].OutputValue" \
  --output text)" --tier dev

# 2. Deploy to S3
aws s3 sync build/ s3://your-frontend-bucket --delete

# 3. Invalidate CloudFront
aws cloudfront create-invalidation --distribution-id YOUR_DIST_ID --paths "/*"
```

## File Structure After Build

```
build/
├── index.html          # Processed template with static paths
├── static/
│   ├── css/
│   │   └── pedigree.css
│   └── js/
│       ├── fhh_build_pedigree.js
│       ├── fhh_display_pedigree.js
│       ├── fhh_load.js
│       └── fhh_move.js
└── config/
    └── lfss.json
```

## Template Processing

The build script replaces Flask template syntax with static paths:

- `{{ url_for('static', filename='css/pedigree.css') }}` → `./static/css/pedigree.css`
- `{{ url_for('static', filename='js/file.js') }}` → `./static/js/file.js`

## JavaScript API Integration

### Key Functions

- **`initializeApiConfig(config)`**: Configures API base URL from loaded config
- **`buildApiUrl(endpoint)`**: Constructs full API URLs or returns relative paths
- **`check_for_files()`**: Loads family list from `/families` endpoint
- **`load_config_and_data(family_id)`**: Loads family data and annotations
- **`save_positions_and_annotations(data)`**: Saves annotation data via API

### Example Usage

```javascript
// Automatically configured based on config.json
await check_for_files(); // Calls buildApiUrl("/families")
const [data, annotations, config] = await load_config_and_data("family_123");
```

## Environment Configuration

### Local Development

- Leave `api.baseUrl` empty in `config/lfss.json`
- Uses relative paths to Flask server
- All routes work locally

### Production

- `api.baseUrl` automatically injected during build
- Uses full API Gateway URLs
- CORS configured for frontend domain

## CloudFront Configuration

The CloudFront distribution serves:

- **Root**: `index.html` as default object
- **Static Assets**: From `static/` directory with caching
- **API Config**: Dynamic configuration from `config/` directory
- **Error Handling**: 404/403 redirect to `index.html` for SPA behavior

## Troubleshooting

### API Gateway Issues

1. Check `config/lfss.json` has correct `api.baseUrl`
2. Verify CORS configuration on API Gateway
3. Ensure API Gateway is deployed before frontend

### Build Issues

1. Verify Python 3 is available
2. Check file permissions in build directory
3. Validate JSON syntax in config files

### Development vs Production

- **Local**: Uses Flask routes with relative paths
- **Production**: Uses API Gateway with full URLs
- **Config**: Automatically switches based on `api.baseUrl` presence
