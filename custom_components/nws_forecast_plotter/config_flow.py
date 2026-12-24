"""Config flow for NWS Forecast Plotter."""

from __future__ import annotations

from typing import Any

from homeassistant.config_entries import ConfigFlow, ConfigFlowResult

from .const import DOMAIN


class NwsForecastPlotterConfigFlow(ConfigFlow, domain=DOMAIN):
    """Confirm setup. Everything else is configured on the card."""

    VERSION = 1

    async def async_step_user(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """Handle setup from the UI."""
        if user_input is not None:
            return self.async_create_entry(title="NWS Forecast Plotter", data={})
        return self.async_show_form(step_id="user")
