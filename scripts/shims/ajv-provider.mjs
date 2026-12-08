// SPDX-License-Identifier: GPL-3.0-or-later
// Stands in for the MCP SDK's validation/ajv-provider.js when bundling. The SDK's server uses it only to
// check a client's answer to an elicitation form (Server.elicitInput), which stackwatch never asks for.
// Bundling it would ship ajv, whose validators are code generated at run time (new Function), and
// scanners read that as code that is downloaded and run.
export class AjvJsonSchemaValidator {
  getValidator() {
    throw new Error('stackwatch bundles no JSON Schema validator: it does not use elicitation');
  }
}
