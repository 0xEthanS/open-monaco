// components/ReactGrab.tsx
"use client";

import { useEffect } from "react";
import { init } from "@/services/react-grab/core";




export const ReactGrab = () => {
	useEffect(() => {
		const cleanup = init();
		return cleanup;
	}, []);

	return null;
};



