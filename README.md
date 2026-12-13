# VOLTRIX
### Cell-to-System Battery Engineering & Digital Twin Platform

**Design. Simulate. Optimise. Validate.**

VOLTRIX is a Python-powered battery engineering platform designed to support the development and analysis of battery energy systems — from individual cell behaviour to complete battery pack configurations.

It brings together electrical and thermal simulation, battery pack design, design optimisation, risk analysis, fault injection, hardware data integration, and Digital Twin calibration in one engineering workspace.

The platform aims to make battery system design more systematic, data-driven, and accessible by helping engineers explore design trade-offs, analyse system behaviour, and compare simulation predictions with experimental hardware data.

---

## Key Features

### 1. Battery Design Studio
- Configure battery pack parameters and design architectures.
- Explore series-parallel configurations.
- Evaluate electrical and thermal performance.
- Run simulations under configurable operating conditions.

### 2. Design Comparison
- Compare multiple battery design architectures.
- Analyse differences in performance and thermal behaviour.
- Evaluate alternative configurations before implementation.

### 3. Design Optimisation
- Explore alternative battery configurations.
- Perform parameter sweeps.
- Identify promising configurations based on simulation results.

### 4. Thermal Estimation
- Estimate battery thermal behaviour under specified operating conditions.
- Evaluate temperature-related design constraints.
- Support thermal design exploration.

### 5. Risk Analysis
- Perform Monte Carlo-based risk analysis.
- Evaluate the effects of parameter variations.
- Compare simulation outcomes across different architectures.

### 6. Fault Injection Lab
- Inject simulated fault conditions.
- Examine system response under abnormal operating conditions.
- Explore the impact of fault detection on system behaviour.

### 7. Conflict Checker
- Identify potential design conflicts.
- Examine engineering constraints and traceability.
- Support systematic design validation.

### 8. Digital Twin & Calibration
- Import experimental hardware datasets.
- Map hardware sensor channels to simulation variables.
- Compare measured and simulated temperature behaviour.
- Perform calibration using experimental data.
- Export calibration results.

### 9. Hardware Explorer
- Upload and inspect hardware datasets.
- Explore sensor measurements and recorded system behaviour.
- Support hardware-to-simulation analysis.

---

## System Architecture

VOLTRIX includes a React-based interactive frontend and a Python-based engineering backend.

| Layer | Technology | Responsibility |
|---|---|---|
| Frontend | React, TypeScript | Interactive engineering interface |
| Build tooling | Vite | Frontend development and production builds |
| Styling | Tailwind CSS | Interface styling |
| Visualisation | Plotly.js | Interactive engineering plots |
| Backend | Python, FastAPI | Backend application and API services |
| Data validation | Pydantic | Configuration and data validation |
| Numerical computing | NumPy, Pandas | Numerical operations and dataset processing |
| Templates | Jinja2 | Server-rendered backend interface |
| Testing | Pytest | Backend testing |

### Project Structure

```text
VOLTRIX/
│
├── src/
│   ├── App.tsx
│   ├── engine.ts
│   ├── hardwareTwin.ts
│   ├── index.css
│   └── components/
│       └── PlotlyChart.tsx
│
├── voltrix/
│   ├── app.py
│   ├── engine.py
│   ├── requirements.txt
│   │
│   ├── models/
│   ├── routers/
│   ├── services/
│   ├── templates/
│   ├── static/
│   └── tests/
│
├── package.json
├── vite.config.ts
├── tsconfig.json
└── README.md
```

### Architecture Overview

```text
                 VOLTRIX
                    |
          Engineering Interface
                    |
             React + TypeScript
                    |
       ┌────────────┴────────────┐
       |                         |
  Simulation Engine       Hardware Twin
       |                         |
       |                  Experimental Data
       |                         |
       └────────────┬────────────┘
                    |
          Engineering Analysis
                    |
     Design | Thermal | Risk | Faults
                    |
          Visualisation & Results


          Python Backend
               |
             FastAPI
               |
       ┌───────┼────────┐
       |       |        |
     Models  Services  Routers
       |       |        |
       └───────┼────────┘
               |
       Simulation & Data
          Processing
```

*The React frontend and FastAPI application are currently separate application components in the repository. Their integration and deployment should be configured according to the intended hosting architecture.*

---

## Getting Started

### Prerequisites

Install the following:

- Python 3.10 or later
- Node.js and npm
- Git

### 1. Clone the repository

```bash
git clone https://github.com/YOUR-USERNAME/VOLTRIX.git
cd VOLTRIX
```

### 2. Run the React frontend

Install dependencies:

```bash
npm install
```

Start the development server:

```bash
npm run dev
```

Open the local URL displayed in your terminal (typically `http://localhost:3000`).

### 3. Run the Python backend

Open a separate terminal:

```bash
cd voltrix
```

Create a virtual environment:

```bash
python -m venv .venv
```

Activate it on Windows:

```bash
.venv\Scripts\activate
```

Install dependencies:

```bash
pip install -r requirements.txt
```

Start the FastAPI server:

```bash
uvicorn app:app --host 127.0.0.1 --port 8000 --reload
```

Access the backend:

- Application: `http://127.0.0.1:8000`
- API documentation: `http://127.0.0.1:8000/docs`
- Health check: `http://127.0.0.1:8000/api/health`

---

## Running Tests

Run the Python backend tests from inside the `voltrix` directory:

```bash
pytest
```

Run frontend type checking and linting from the repository root:

```bash
npm run lint
```

Build the frontend for production:

```bash
npm run build
```

---

## Hardware Data Integration

VOLTRIX includes a hardware data integration workflow designed to connect experimental measurements with simulation outputs.

The Digital Twin module supports:

- CSV dataset upload.
- Hardware sensor channel mapping.
- Measured-versus-simulated comparison.
- Temperature alignment and calibration.
- Calibration result export.

Experimental datasets can be used to evaluate how closely simulation predictions correspond to recorded hardware behaviour.

---

## Deployment

The frontend uses Vite and can be built for deployment on platforms such as Vercel.

The Python backend includes a Vercel deployment configuration. For production deployments, consider the execution limits of serverless functions and use persistent storage for uploaded experimental datasets where required.

For longer-running simulations and persistent hardware data processing, a dedicated Python hosting environment may be more appropriate.

---

## Project Vision

Battery engineering requires balancing several interconnected factors:

- Electrical performance
- Thermal behaviour
- System reliability
- Safety and fault tolerance
- Design complexity
- Hardware validation

VOLTRIX aims to bring these engineering considerations into a unified digital environment, helping bridge the gap between theoretical battery design, simulation, and experimental validation.

---

## Technology Stack

**Python · FastAPI · React · TypeScript · NumPy · Pandas · Plotly.js · Tailwind CSS · Vite · Pytest**
