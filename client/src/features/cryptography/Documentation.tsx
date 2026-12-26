import { Link } from 'react-router-dom';
import { Notice, PageTitle, Panel } from './components';

export function Documentation() {
  return (
    <>
      <PageTitle
        eyebrow="Benchmark and security methodology"
        title="Research guide"
        description="Run a controlled experiment, inspect its limitations, and export the evidence."
      />
      <div className="crypto-documentation">
        <Panel title="1 · Choose implementations">
          <p>
            Open the <Link to="/cryptography/registry">Algorithm Registry</Link> to inspect
            installed adapters, parameter sets, library versions, source revisions, and supported
            operations. Unavailable implementations cannot execute. Registration adds reviewed
            metadata for an already installed allowlisted adapter; code upload and dynamic imports
            are not supported.
          </p>
        </Panel>
        <Panel title="2 · Configure a benchmark">
          <p>
            In <Link to="/cryptography/benchmark">Benchmark Lab</Link>, select one implementation
            and the operations to measure. Choose iterations, warmup, repetitions,
            synthetic message sizes where applicable, and a timeout within the engine
            limits. Warmup samples are excluded from measurement. KEM has no message-size dimension;
            signature inputs apply to sign and verify.
          </p>
          <p>
            Execution is sequential at the library binding level. The input seed controls synthetic
            test inputs and ordering; it never controls cryptographic randomness. Save the
            configuration and environment alongside results for reproducibility.
          </p>
        </Panel>
        <Panel title="3 · Monitor execution">
          <p>
            Create & run saves an experiment and starts a worker job. The result page polls while
            queued or running and stops at a terminal status. Cancel requests stop active work; they
            do not erase previous successful results. If the service disconnects, retry with the
            retained configuration. A failed start leaves a saved draft available in History.
          </p>
        </Panel>
        <Panel title="Network and protocol benchmarks">
          <p>
            Use the <Link to="/cryptography/protocols">Network &amp; Protocol Lab</Link> to measure
            loopback handshakes for one TLS group or one standalone key establishment implementation. The worker
            verifies observed TLS parameters and records bytes at the socket boundary. Hybrid TLS
            uses the selected classical certificate authentication.
          </p>
        </Panel>
        <Panel title="Advanced measurements">
          <p>
            Use standard timing, hardware counters, hardware energy, or detailed Python memory as
            separate runs. Check worker capabilities before configuring a run. Package energy
            includes unrelated load, and Python tracing does not report native heap or stack
            allocations. Profiled per-operation timings are diagnostic.
          </p>
        </Panel>
        <Panel title="4 · Interpret measurements">
          <p>
            Performance views show per-case wall-clock latency, percentiles, throughput, recorded
            distributions, and latency versus input size. Each repetition uses a fresh case process.
            Per-case measurements remain separate; aggregate rows weight each case process equally.
            Box plots show min, Q1, median, Q3, and max without outlier removal. Optional log axes
            include only positive latency values and identify excluded cases.
          </p>
          <p>
            Times use ns, µs, or ms; artifact and memory sizes use bytes or binary KiB/MiB. Missing
            measurements are marked Not measured, never replaced with zero. Process RSS includes
            Python and libraries. Baseline is sampled after setup, and peak includes setup and
            warmups. Incremental peak is unavailable if the OS high-water mark cannot resolve
            post-setup growth.
          </p>
          <p>
            Percentiles use the engine’s statistics. A null confidence interval means Not estimated;
            see methodology. Intervals use an equal-weight bootstrap of the mean of process-level
            estimates with at least 10 repetitions and observed variation. Within-process samples
            are descriptive, and stability labels use a 10% CV heuristic. Review environment
            metadata for confidence-interval methodology and timing overhead.
          </p>
        </Panel>
        <Panel title="5 · Review correctness and security">
          <p>
            <Link to="/cryptography/security">Security Evaluation</Link> runs checks on one implementation at a time, including correctness and
            conformance, bounded robustness, cleanup lifecycle checks, and a public-input timing
            screen with fresh repetitions and positive and negative controls. Native memory safety,
            zeroization and physical traces require compatible reviewed instrumentation. Read each
            finding’s methodology, expected and observed behavior, evidence, limitations, and
            reference. PASS, FAIL, POTENTIAL ISSUE, NO SIGNIFICANT EVIDENCE DETECTED, INCONCLUSIVE,
            NOT SUPPORTED, and NOT RUN describe individual checks; none is an aggregate security
            score.
          </p>
          <Notice>
            Timing observations do not establish constant-time behavior or cryptographic security.
            Formal verification, full cryptanalysis, side-channel certification, arbitrary adapter
            installation, and distributed benchmarking are not supported by the current worker.
          </Notice>
        </Panel>
        <Panel title="6 · Compare and export">
          <p>
            Select at least two experiments in{' '}
            <Link to="/cryptography/history">Experiment History</Link> or{' '}
            <Link to="/cryptography/compare">Compare Results</Link>. Match operation, message size,
            sampling, hardware, runtime, implementation provenance, and measurement scope before
            interpreting differences. Comparability warnings remain visible. Different security
            parameters must not be treated as equivalent security.
          </p>
          <p>
            <Link to="/cryptography/history">History</Link> exports real server results as full
            JSON, summary CSV, raw CSV, environment JSON, repetition aggregates CSV, baseline
            comparisons CSV, security findings CSV, raw timing CSV, and a printable HTML report.
            Export errors are shown in place. Rename changes a saved experiment’s label; duplicate
            opens its configuration for a new experiment. Deletion requires explicit confirmation
            and removes saved evidence.
          </p>
        </Panel>
      </div>
    </>
  );
}
