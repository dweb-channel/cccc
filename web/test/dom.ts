// Happy DOM has no Web Animations API. A popup without animations can close immediately.
if (typeof Element !== "undefined") Element.prototype.getAnimations ??= () => [];
