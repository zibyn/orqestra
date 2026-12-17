import { useEffect } from "react";

/** Whether the event comes from a field that owns the keys, as `C` and `j/k` also assume. */
function isTypingTarget(target: EventTarget | null) {
	return (
		target instanceof HTMLElement &&
		(target.isContentEditable ||
			target.closest("input, textarea, select") !== null)
	);
}

/**
 * The app-wide shortcuts: `Cmd/Ctrl+K` opens the command menu and `?` the shortcuts sheet. Both are ignored
 * while typing and while another dialog owns the keyboard, so the Workspace's `C` and the Issue `j/k` keep
 * their behavior.
 */
export function useGlobalShortcuts({
	onCommandMenu,
	onShortcuts,
}: {
	onCommandMenu: () => void;
	onShortcuts: () => void;
}) {
	useEffect(() => {
		function onKeyDown(event: KeyboardEvent) {
			if (event.defaultPrevented || event.isComposing) return;
			if (isTypingTarget(event.target)) return;
			// a dialog (Create issue, the command menu itself) owns the keyboard while it is open
			if (document.querySelector('[role="dialog"], [role="alertdialog"]'))
				return;
			if (
				event.key === "k" &&
				(event.metaKey || event.ctrlKey) &&
				!event.altKey
			) {
				event.preventDefault();
				onCommandMenu();
				return;
			}
			if (
				event.key === "?" &&
				!event.metaKey &&
				!event.ctrlKey &&
				!event.altKey
			) {
				event.preventDefault();
				onShortcuts();
			}
		}
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [onCommandMenu, onShortcuts]);
}
