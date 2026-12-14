import { describe, expect, it } from "vitest";
import { optionsToRows, rowsToOptions } from "./field-options";

describe("field options conversion", () => {
	it("keeps an existing option's id when its label changes", () => {
		expect(
			rowsToOptions([
				{ id: "prio-high", label: "High priority" },
				{ id: "custom-1", label: "Low" },
			]),
		).toEqual([
			{ id: "prio-high", label: "High priority" },
			{ id: "custom-1", label: "Low" },
		]);
	});

	it("derives unique ids for new options without colliding with existing ones", () => {
		expect(
			rowsToOptions([
				{ label: "High priority" },
				{ label: "High priority" },
				{ id: "high-priority-2", label: "Existing" },
				{ label: "高" },
			]),
		).toEqual([
			{ id: "high-priority", label: "High priority" },
			{ id: "high-priority-3", label: "High priority" },
			{ id: "high-priority-2", label: "Existing" },
			{ id: "高", label: "高" },
		]);
	});

	it("round-trips existing API options through editor rows", () => {
		const options = [
			{ id: "high", label: "High", color: "#ff0000" },
			{ id: "low", label: "Low" },
		];
		expect(optionsToRows(options)).toEqual([
			{ id: "high", label: "High", color: "#ff0000" },
			{ id: "low", label: "Low" },
		]);
		expect(rowsToOptions(optionsToRows(options))).toEqual(options);
	});

	it("filters empty rows and omits empty colors", () => {
		expect(
			rowsToOptions([
				{ label: "  " },
				{ label: "Red", color: "#ff0000" },
				{ id: "blank", label: "   " },
				{ label: "Blue", color: "" },
			]),
		).toEqual([
			{ id: "red", label: "Red", color: "#ff0000" },
			{ id: "blue", label: "Blue" },
		]);
	});
});
