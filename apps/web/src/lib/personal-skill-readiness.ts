/** What stops a personal Skill from running now, from the api's readiness flags and its current version. */
export function personalSkillReadiness(
	skill: { sandboxReady: boolean; scriptsAvailable: boolean },
	current?: { hasScripts: boolean },
) {
	return {
		sandboxNotReady: !skill.sandboxReady,
		scriptsUnavailable: current?.hasScripts === true && !skill.scriptsAvailable,
	};
}
