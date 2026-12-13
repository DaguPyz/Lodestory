// Adapted from openai/codex e783d554, extension-api/src/tool_policy.rs.
// Lodestory has only standalone dynamic functions in the default namespace.
type ToolName = String;
/// Supply through `ExtensionDataInit` before starting a thread. The host captures
/// the policy once; later extension-state changes cannot relax it. Callers must
/// supply it again when resuming a thread.
#[derive(Clone, Debug)]
pub struct ToolPolicy {
    /// `None` keeps ordinary tool selection; an empty list permits no tools.
    /// Names include their namespace; plain names use the default namespace.
    /// Generated tools such as Code Mode's `exec` and `wait` must also be listed.
    pub allowed_tools: Option<Vec<ToolName>>,
    /// Only dispatch standalone client functions supplied at startup on a fresh
    /// ephemeral thread. This pins handlers even if a built-in has the same name.
    /// A step restriction cannot turn this on later.
    pub dynamic_tools_only: bool,
    /// Omit core tools unless the thread and every ready environment use a managed sandbox.
    /// The metadata-only `environment_info` lookup is exempt and still subject to `allowed_tools`.
    pub require_managed_sandbox: bool,
    /// Omit shell tools when unified exec is disabled, instead of using one-shot exec.
    pub require_unified_exec: bool,
    /// Advertise additional-permission arguments when the feature is enabled.
    pub expose_additional_permissions: bool,
}

impl Default for ToolPolicy {
    fn default() -> Self {
        Self {
            allowed_tools: None,
            dynamic_tools_only: false,
            require_managed_sandbox: false,
            require_unified_exec: false,
            expose_additional_permissions: true,
        }
    }
}

impl ToolPolicy {
    /// Combine restrictions without granting access denied by either policy.
    pub fn intersect(&self, other: &Self) -> Self {
        let allowed_tools = match &self.allowed_tools {
            Some(tools) => Some(
                tools
                    .iter()
                    .filter(|tool| other.allows(tool))
                    .cloned()
                    .collect(),
            ),
            None => other.allowed_tools.clone(),
        };
        Self {
            allowed_tools,
            dynamic_tools_only: self.dynamic_tools_only || other.dynamic_tools_only,
            require_managed_sandbox: self.require_managed_sandbox || other.require_managed_sandbox,
            require_unified_exec: self.require_unified_exec || other.require_unified_exec,
            expose_additional_permissions: self.expose_additional_permissions
                && other.expose_additional_permissions,
        }
    }

    pub fn allows(&self, tool: &ToolName) -> bool {
        self.allowed_tools
            .as_ref()
            .is_none_or(|tools| tools.contains(tool))
    }
}
