"use client"


import { ATTRIBUTE_NAME } from "@/services/react-grab/utils/mount-root";






export const getElementAtPosition = (
	clientX: number,
	clientY: number,
): Element | null => {
	const elementsAtPoint = document.elementsFromPoint(clientX, clientY);

	for (const candidateElement of elementsAtPoint) {
		if (isValidGrabbableElement(candidateElement)) {
			return candidateElement;
		}
	}

	return null;
};




const isValidGrabbableElement = (element: Element): boolean => {
	if (element.closest(`[${ATTRIBUTE_NAME}]`)) {
		return false;
	}

	const computedStyle = window.getComputedStyle(element);
	if (!isElementVisible(element, computedStyle)) {
		return false;
	}

	if (computedStyle.pointerEvents === "none") {
		return false;
	}

	return true;
};




const isElementVisible = (
	element: Element,
	computedStyle: CSSStyleDeclaration = window.getComputedStyle(element)
) => {
	return (
		computedStyle.display !== "none" &&
		computedStyle.visibility !== "hidden" &&
		computedStyle.opacity !== "0"
	);
};








