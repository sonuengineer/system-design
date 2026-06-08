/**
 * Week 10: Distributed Tracing — OpenTelemetry Setup
 *
 * Configures OpenTelemetry SDK with Jaeger exporter for distributed tracing
 * across Gateway → Order → Payment → Inventory services.
 */

const { diag, DiagConsoleLogger, DiagLogLevel } = require("@opentelemetry/api");
const { NodeTracerProvider } = require("@opentelemetry/sdk-trace-node");
const { SimpleSpanProcessor } = require("@opentelemetry/sdk-trace-base");
const { JaegerExporter } = require("@opentelemetry/exporter-jaeger");
const { Resource } = require("@opentelemetry/resources");
const { SemanticResourceAttributes } = require("@opentelemetry/semantic-conventions");
const { ExpressInstrumentation } = require("@opentelemetry/instrumentation-express");
const { HttpInstrumentation } = require("@opentelemetry/instrumentation-http");
const { registerInstrumentations } = require("@opentelemetry/instrumentation");

// Enable debug logging in development
// diag.setLogger(new DiagConsoleLogger(), DiagLogLevel.DEBUG);

const JAEGER_HOST = process.env.JAEGER_HOST || "localhost";
const SERVICE_NAME = process.env.OTEL_SERVICE_NAME || "unknown-service";

const exporter = new JaegerExporter({
  endpoint: `http://${JAEGER_HOST}:14268/api/traces`,
});

const provider = new NodeTracerProvider({
  resource: new Resource({
    [SemanticResourceAttributes.SERVICE_NAME]: SERVICE_NAME,
    [SemanticResourceAttributes.SERVICE_VERSION]: "1.0.0",
    "deployment.environment": process.env.NODE_ENV || "development",
  }),
});

provider.addSpanProcessor(new SimpleSpanProcessor(exporter));
provider.register();

registerInstrumentations({
  instrumentations: [
    new HttpInstrumentation(),
    new ExpressInstrumentation(),
  ],
});

console.log(`[tracer] OpenTelemetry initialized for "${SERVICE_NAME}" → Jaeger at ${JAEGER_HOST}:14268`);

module.exports = provider;
