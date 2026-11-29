import React from "react";

const ink = "#edf3f1",
  muted = "#b6c5c2",
  grid = "#384749";
const qtColor = "#76e0cb",
  controlColor = "#f3b879";
const format = (n, digits = 2) =>
  n.toLocaleString("en-US", { maximumFractionDigits: digits });
const number = Number.isFinite;

function ParameterBars({ plan, angles }) {
  const qt = plan.qt_trainable,
    classical = plan.weights;
  const scale = 332 / Math.max(qt, classical);
  const saving = (1 - qt / classical) * 100;
  return (
    <g transform="translate(698 112)">
      <text fontSize="21" fontWeight="600">
        Training budget
      </text>
      <text y="40" fontSize="32" fill={qtColor}>
        {format(Math.abs(saving), 1)}% {saving >= 0 ? "fewer" : "more"}
      </text>
      <text y="65" fill={muted}>
        parameters optimized by QT-LSTM
      </text>
      {[
        ["QT-LSTM", qt, qtColor],
        ["Classical LSTM", classical, controlColor],
      ].map(([name, value, color], i) => (
        <g key={name} transform={`translate(0 ${95 + 48 * i})`}>
          <text>{name}</text>
          <text x="332" textAnchor="end">
            {format(value, 0)}
          </text>
          <rect y="9" width="332" height="8" fill={grid} />
          <rect y="9" width={value * scale} height="8" fill={color} />
        </g>
      ))}
      <text y="199" fill={muted}>
        {angles} rotation angles + {format(qt - angles, 0)} mapper parameters
      </text>
      <text y="222" fill={muted}>
        generate {format(classical, 0)} classical LSTM weights.
      </text>
    </g>
  );
}

function StateHistory({ frames, qubits, maxEpoch }) {
  const w = 559,
    h = 174,
    left = 52,
    top = 38,
    row = h / qubits;
  // Preserve the probability range and the real epoch positions on both axes.
  const cell = w / maxEpoch;
  const stride = Math.max(1, Math.ceil(maxEpoch / 160));
  const bands = [];
  for (const frame of frames) {
    if (!frame.one_probabilities) continue;
    const start = 1 + Math.floor((frame.epoch - 1) / stride) * stride;
    let band = bands.at(-1);
    if (band?.start !== start) {
      band = {
        start,
        end: frame.epoch,
        count: 0,
        totals: Array(qubits).fill(0),
      };
      bands.push(band);
    }
    band.end = frame.epoch;
    band.count++;
    frame.one_probabilities.forEach((p, q) => {
      band.totals[q] += p;
    });
  }
  return (
    <g transform="translate(34 112)">
      <text fontSize="21" fontWeight="600">
        How the qubit states changed
      </text>
      <text y="23" fill={muted}>
        Final probability of measuring 1 ·{" "}
        {stride === 1
          ? "one column per epoch"
          : `means across ${stride}-epoch bands`}
      </text>
      <rect x={left} y={top} width={w} height={h} fill="#243133" />
      {bands.map((b) =>
        b.totals.map((total, q) => (
          <rect
            key={b.start + "-" + q}
            x={left + (b.start - 1) * cell}
            y={top + q * row}
            width={(b.end - b.start + 1) * cell}
            height={row - 1}
            fill={qtColor}
            opacity={total / b.count}
          >
            <title>{`q${q}, epochs ${b.start}–${b.end} · mean P(1) ${format((total / b.count) * 100, 1)}%`}</title>
          </rect>
        )),
      )}
      {Array.from(
        { length: qubits },
        (_, q) =>
          (qubits <= 12 || q % 2 === 0) && (
            <text
              key={q}
              x={left - 8}
              y={top + (q + 0.7) * row}
              fontSize={Math.min(14, row)}
              textAnchor="end"
            >
              q{q}
            </text>
          ),
      )}
      <text x={left} y={h + top + 20} fill={muted}>
        Epoch 1
      </text>
      <text x={left + w} y={h + top + 20} fill={muted} textAnchor="end">
        {maxEpoch}
      </text>
      <text x={left} y={h + top + 42} fontSize="13" fill={muted}>
        Dark 0%
      </text>
      {Array.from({ length: 10 }, (_, i) => (
        <rect
          key={i}
          x={left + 62 + i * 10}
          y={h + top + 33}
          width="10"
          height="9"
          fill={qtColor}
          opacity={(i + 1) / 10}
        />
      ))}
      <text x={left + 171} y={h + top + 42} fontSize="13" fill={muted}>
        Bright 100%
      </text>
    </g>
  );
}

function ValidationCurve({ frames, control, unit, maxEpoch }) {
  const left = 52,
    top = 58,
    w = 559,
    h = 114,
    shown = frames.at(-1).epoch;
  const classical = control.filter(
    (r) => r.epoch <= shown && number(r.validation),
  );
  const q = frames.filter((r) => number(r.validation));
  const max =
    Math.max(
      0.001,
      ...q.map((r) => r.validation),
      ...classical.map((r) => r.validation),
    ) * 1.08;
  const x = (e) => left + (w * (e - 1)) / Math.max(1, maxEpoch - 1),
    y = (v) => top + h * (1 - v / max);
  return (
    <g transform="translate(34 406)">
      <text fontSize="21" fontWeight="600">
        Validation error during training
      </text>
      <text y="26" fill={qtColor}>
        QT-LSTM
      </text>
      <text x="100" y="26" fill={classical.length ? controlColor : muted}>
        {classical.length
          ? "Classical LSTM"
          : "Classical curve unavailable for this phase"}
      </text>
      {[0, 0.5, 1].map((f) => (
        <g key={f}>
          <path d={`M${left} ${y(f * max)}h${w}`} stroke={grid} />
          <text
            x={left - 8}
            y={y(f * max) + 5}
            textAnchor="end"
            fontSize="13"
            fill={muted}
          >
            {format(f * max, 1)}
          </text>
        </g>
      ))}
      {[
        [q, qtColor],
        [classical, controlColor],
      ].map(
        ([series, color]) =>
          series.length > 0 && (
            <g key={color}>
              <path
                d={series
                  .map(
                    (r, i) =>
                      (i ? "L" : "M") +
                      x(r.epoch).toFixed(2) +
                      " " +
                      y(r.validation).toFixed(2),
                  )
                  .join(" ")}
                stroke={color}
                fill="none"
                strokeWidth="2.8"
              />
              <circle
                cx={x(series.at(-1).epoch)}
                cy={y(series.at(-1).validation)}
                r="4"
                fill={color}
              />
            </g>
          ),
      )}
      <text x={left} y="194" fill={muted}>
        Epoch 1
      </text>
      <text x={left + w} y="194" fill={muted} textAnchor="end">
        {maxEpoch}
      </text>
      <text x={left} y="220" fill={muted}>
        Mean absolute error ({unit}) · lower is better
      </text>
    </g>
  );
}

export function QuantumFigure({
  frames,
  control = [],
  plan,
  result,
  classical,
  unit,
  name,
  context,
  epochs,
  warm,
  svgRef,
}) {
  const last = frames.at(-1);
  if (!last) return null;
  const qtError = result?.metrics?.qt?.mae,
    classicalError = classical?.metrics?.classical?.mae;
  const paired = number(qtError) && number(classicalError);
  const delta = paired ? qtError - classicalError : null;
  return (
    <svg
      ref={svgRef}
      xmlns="http://www.w3.org/2000/svg"
      width="1080"
      height="664"
      viewBox="0 0 1080 664"
      role="img"
      aria-label="Quantum training state evolution, training parameter budget and matched forecast performance"
      style={{ display: "block", width: "100%", height: "auto" }}
      fontFamily="Arial, Helvetica, sans-serif"
      fontSize="16"
      fill={ink}
    >
      <title>{`Quantum training · ${name} · epoch ${last.epoch}`}</title>
      <rect width="1080" height="664" fill="#151c1e" />
      <text x="34" y="43" fontSize="30" fontWeight="600">
        Quantum training across epochs
      </text>
      <text x="34" y="73" fontSize="16" fill={muted}>
        {name.length > 53 ? name.slice(0, 50) + "…" : name} · {context} ·{" "}
        {warm ? "pretraining" : "fit"}
      </text>
      <text x="1030" y="43" textAnchor="end" fill={qtColor} fontSize="22">
        Epoch {last.epoch} / {epochs}
      </text>
      <path d="M34 87H1046 M665 104V633 M34 373H1046" stroke={grid} />
      <StateHistory frames={frames} qubits={last.qubits} maxEpoch={epochs} />
      <ParameterBars plan={plan} angles={last.angles.flat().length} />
      <ValidationCurve
        frames={frames}
        control={control}
        unit={unit}
        maxEpoch={epochs}
      />
      <g transform="translate(698 406)">
        <text fontSize="21" fontWeight="600">
          Held-out forecast error
        </text>
        <text y="26" fill={muted}>
          Best validation checkpoints · target fold
        </text>
        {[
          [qtError, "QT-LSTM", qtColor],
          [classicalError, "Classical LSTM", controlColor],
        ].map(([v, label, color], i) => (
          <g key={label} transform={`translate(0 ${70 + i * 38})`}>
            <text>{label}</text>
            <text x="332" textAnchor="end" fill={color} fontSize="22">
              {number(v) ? format(v) + " " + unit : "Pending"}
            </text>
          </g>
        ))}
        {paired ? (
          <>
            <text y="160" fontSize="22">
              {delta === 0
                ? "Equal held-out MAE"
                : format(Math.abs(delta)) +
                  " " +
                  unit +
                  " " +
                  (delta > 0 ? "higher" : "lower") +
                  " QT error"}
            </text>
            <text y="190" fill={muted}>
              Same fold, seed and initialization.
            </text>
          </>
        ) : (
          <text y="160" fill={muted}>
            Complete both arms for a paired result.
          </text>
        )}
      </g>
    </svg>
  );
}
