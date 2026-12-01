from __future__ import annotations

import json
import unittest

from integrations.openai_client import (
    HTTPResponse,
    OpenAIClientError,
    OpenAIResponsesClient,
    OpenAISettings,
    configuration_status,
)
from services.ai_service import (
    AISuggestionError,
    AISuggestionService,
    SuggestionContext,
    TaxonomyAttribute,
    VerifiedAttributeCandidate,
    VerifiedFact,
)


def response_document(text: str, *, status: str = "completed") -> bytes:
    return json.dumps(
        {
            "status": status,
            "output": [{"type": "message", "content": [{"type": "output_text", "text": text}]}],
        }
    ).encode()


class FakeProvider:
    def __init__(self, raw: str, *, model: str = "test-model", error: Exception | None = None):
        self.settings = OpenAISettings(api_key="never-print-this", model=model)
        self.raw = raw
        self.error = error
        self.calls: list[dict] = []

    def create_structured_response(self, **kwargs) -> str:
        self.calls.append(kwargs)
        if self.error:
            raise self.error
        return self.raw


def valid_output(*, title: str = "Brand Cotton Chair 45 cm", attributes: list | None = None) -> str:
    return json.dumps(
        {
            "title": title,
            "attributes": attributes if attributes is not None else [
                {"name": "Material", "value": "Cotton", "sourceRefs": ["otto:title:material"]}
            ],
        }
    )


def context() -> SuggestionContext:
    return SuggestionContext(
        source_title="Brand Chair Cotton 45 cm",
        verified_facts=(
            VerifiedFact("otto:title:material", "material", "Cotton", preserve_in_title=True),
            VerifiedFact("otto:title:size", "size", "45 cm", preserve_in_title=True),
        ),
        taxonomy=(TaxonomyAttribute("Material", ("Cotton", "Linen")),),
        attribute_candidates=(VerifiedAttributeCandidate("Material", "Cotton", "otto:title:material"),),
    )


class OpenAIClientTests(unittest.TestCase):
    def test_environment_configuration_is_bounded_and_secret_is_not_represented(self):
        environment = {
            "OTTORESTART_OPENAI_API_KEY": "server-secret",
            "OTTORESTART_OPENAI_MODEL": "gpt-test-1",
            "OTTORESTART_OPENAI_TIMEOUT_SECONDS": "12",
            "OTTORESTART_OPENAI_MAX_OUTPUT_TOKENS": "800",
            "OTTORESTART_OPENAI_MAX_INPUT_BYTES": "2048",
        }
        settings = OpenAISettings.from_environment(environment)
        self.assertEqual(settings.timeout_seconds, 12)
        self.assertEqual(settings.max_output_tokens, 800)
        self.assertEqual(settings.max_input_bytes, 2048)
        self.assertNotIn("server-secret", repr(settings))
        self.assertNotIn("server-secret", repr(configuration_status(environment, enabled=True)))

    def test_missing_configuration_does_not_report_ready_or_expose_key(self):
        status = configuration_status({}, enabled=True)
        self.assertEqual(status, {
            "enabled": True, "configured": False, "available": False,
            "state": "NOT_CONFIGURED", "model": None,
        })

    def test_responses_request_uses_fixed_host_schema_and_bounded_request(self):
        captured = {}

        def transport(host, path, headers, body, timeout):
            captured.update(host=host, path=path, headers=dict(headers), body=json.loads(body), timeout=timeout)
            return HTTPResponse(200, response_document('{"title":"x","attributes":[]}'))

        settings = OpenAISettings("server-secret", "gpt-test-1", timeout_seconds=7, max_output_tokens=321)
        client = OpenAIResponsesClient(settings, enabled=True, transport=transport)
        result = client.create_structured_response(
            instructions="Return JSON.", input_data={"sourceTitle": "x"},
            schema_name="suggestion", schema={"type": "object", "additionalProperties": False},
        )
        self.assertEqual(result, '{"title":"x","attributes":[]}')
        self.assertEqual(captured["host"], "api.openai.com")
        self.assertEqual(captured["path"], "/v1/responses")
        self.assertEqual(captured["timeout"], 7)
        self.assertEqual(captured["headers"]["Authorization"], "Bearer server-secret")
        self.assertEqual(captured["body"]["model"], "gpt-test-1")
        self.assertEqual(captured["body"]["max_output_tokens"], 321)
        self.assertFalse(captured["body"]["store"])
        self.assertEqual(captured["body"]["text"]["format"]["type"], "json_schema")
        self.assertTrue(captured["body"]["text"]["format"]["strict"])

    def test_input_budget_blocks_before_transport_and_http_errors_do_not_retry(self):
        calls = []
        settings = OpenAISettings("server-secret", "gpt-test-1", max_input_bytes=512)
        client = OpenAIResponsesClient(settings, enabled=True, transport=lambda *args: calls.append(args))
        with self.assertRaises(OpenAIClientError) as raised:
            client.create_structured_response(
                instructions="Return JSON.", input_data={"x": "z" * 1000},
                schema_name="suggestion", schema={"type": "object"},
            )
        self.assertEqual(raised.exception.code, "OPENAI_INPUT_BUDGET_EXCEEDED")
        self.assertEqual(calls, [])

        calls.clear()
        client = OpenAIResponsesClient(
            OpenAISettings("server-secret", "gpt-test-1"),
            enabled=True,
            transport=lambda *args: (calls.append(args) or HTTPResponse(429, b"provider details")),
        )
        with self.assertRaises(OpenAIClientError) as raised:
            client.create_structured_response(
                instructions="Return JSON.", input_data={},
                schema_name="suggestion", schema={"type": "object"},
            )
        self.assertEqual(raised.exception.code, "OPENAI_HTTP_ERROR")
        self.assertEqual(len(calls), 1)
        self.assertNotIn("provider details", str(raised.exception))

    def test_refusal_incomplete_timeout_and_invalid_response_are_explicit(self):
        base = OpenAISettings("server-secret", "gpt-test-1")
        refusal = {
            "status": "completed",
            "output": [{"type": "message", "content": [{"type": "refusal", "refusal": "private reason"}]}],
        }
        for body, expected in [
            (json.dumps(refusal).encode(), "OPENAI_REFUSED"),
            (response_document("{}", status="incomplete"), "OPENAI_INCOMPLETE_RESPONSE"),
            (b"not-json", "OPENAI_INVALID_RESPONSE"),
        ]:
            client = OpenAIResponsesClient(base, enabled=True, transport=lambda *args, body=body: HTTPResponse(200, body))
            with self.subTest(code=expected), self.assertRaises(OpenAIClientError) as raised:
                client.create_structured_response(
                    instructions="Return JSON.", input_data={},
                    schema_name="suggestion", schema={"type": "object"},
                )
            self.assertEqual(raised.exception.code, expected)
            self.assertNotIn("private reason", str(raised.exception))

        def timeout(*_args):
            raise TimeoutError("contains private URL")

        client = OpenAIResponsesClient(base, enabled=True, transport=timeout)
        with self.assertRaises(OpenAIClientError) as raised:
            client.create_structured_response(
                instructions="Return JSON.", input_data={},
                schema_name="suggestion", schema={"type": "object"},
            )
        self.assertEqual(raised.exception.code, "OPENAI_TIMEOUT")
        self.assertNotIn("private URL", str(raised.exception))

    def test_client_is_disabled_by_default_and_does_not_call_transport(self):
        calls = []
        client = OpenAIResponsesClient(
            OpenAISettings("server-secret", "gpt-test-1"),
            transport=lambda *args: calls.append(args),
        )
        with self.assertRaises(OpenAIClientError) as raised:
            client.create_structured_response(
                instructions="Return JSON.", input_data={},
                schema_name="suggestion", schema={"type": "object"},
            )
        self.assertEqual(raised.exception.code, "OPENAI_DISABLED")
        self.assertEqual(calls, [])


class AISuggestionServiceTests(unittest.TestCase):
    def service(self, raw: str, *, error: Exception | None = None) -> tuple[AISuggestionService, FakeProvider]:
        provider = FakeProvider(raw, error=error)
        return AISuggestionService(provider, enabled=True), provider

    def test_returns_only_manual_review_suggestions_with_verified_refs(self):
        service, provider = self.service(valid_output())
        result = service.suggest(context())
        self.assertEqual(result.title, "Brand Cotton Chair 45 cm")
        self.assertEqual(result.attributes[0].source_refs, ("otto:title:material",))
        self.assertTrue(result.manual_review_required)
        self.assertEqual(result.review_reasons, ("AI_SUGGESTION_REQUIRES_REVIEW",))
        self.assertFalse(hasattr(result, "status"))
        self.assertFalse(hasattr(result, "gtin"))
        self.assertIn("additionalProperties", provider.calls[0]["schema"])

    def test_rejects_long_identical_and_unsupported_title_terms(self):
        cases = [
            ("Brand Chair Cotton 45 cm " + "x" * 60, "AI_TITLE_INVALID"),
            ("Brand Chair Cotton 45 cm", "AI_TITLE_UNCHANGED"),
            ("Brand Cotton Chair 45 cm 60", "AI_TITLE_UNVERIFIED_TERM"),
            ("Brand Cotton Chair 45 cm certified", "AI_TITLE_UNVERIFIED_TERM"),
            ("Brand Chair 45 cm", "AI_TITLE_FACT_DROPPED"),
        ]
        for title, expected in cases:
            service, _ = self.service(valid_output(title=title, attributes=[]))
            with self.subTest(code=expected, title=title), self.assertRaises(AISuggestionError) as raised:
                service.suggest(context())
            self.assertEqual(raised.exception.code, expected)

    def test_rejects_fabricated_enum_dimensions_certificates_and_refs(self):
        cases = [
            ([{"name": "Material", "value": "Polyester", "sourceRefs": ["otto:title:material"]}], "AI_ATTRIBUTE_UNVERIFIED"),
            ([{"name": "Dimension", "value": "60 cm", "sourceRefs": ["otto:title:size"]}], "AI_ATTRIBUTE_UNVERIFIED"),
            ([{"name": "Certificate", "value": "CE", "sourceRefs": ["otto:title:material"]}], "AI_ATTRIBUTE_UNVERIFIED"),
            ([{"name": "Material", "value": "Cotton", "sourceRefs": ["unverified"]}], "AI_ATTRIBUTE_SOURCE_REF_INVALID"),
        ]
        for attributes, expected in cases:
            service, _ = self.service(valid_output(attributes=attributes))
            with self.subTest(code=expected), self.assertRaises(AISuggestionError) as raised:
                service.suggest(context())
            self.assertEqual(raised.exception.code, expected)

    def test_invalid_json_refusal_timeout_and_disabled_mode_fail_closed(self):
        service, _ = self.service("not-json")
        with self.assertRaises(AISuggestionError) as raised:
            service.suggest(context())
        self.assertEqual(raised.exception.code, "AI_OUTPUT_INVALID_JSON")

        for error, expected in [
            (OpenAIClientError("OPENAI_REFUSED"), "OPENAI_REFUSED"),
            (OpenAIClientError("OPENAI_TIMEOUT"), "OPENAI_TIMEOUT"),
        ]:
            service, _ = self.service("", error=error)
            with self.subTest(code=expected), self.assertRaises(AISuggestionError) as raised:
                service.suggest(context())
            self.assertEqual(raised.exception.code, expected)

        disabled_provider = FakeProvider(valid_output())
        disabled = AISuggestionService(disabled_provider, enabled=False)
        with self.assertRaises(AISuggestionError) as raised:
            disabled.suggest(context())
        self.assertEqual(raised.exception.code, "OPENAI_DISABLED")
        self.assertEqual(disabled_provider.calls, [])

    def test_repeated_same_input_has_stable_hash_and_prompt_model_are_versioned(self):
        service, provider = self.service(valid_output(attributes=[]))
        first = service.suggest(context())
        second = service.suggest(context())
        self.assertEqual(first.input_hash, second.input_hash)
        self.assertEqual(first.prompt_version, second.prompt_version)
        self.assertEqual(first.schema_version, second.schema_version)
        changed_model = FakeProvider(valid_output(attributes=[]), model="another-model")
        self.assertNotEqual(first.input_hash, AISuggestionService(changed_model, enabled=True).suggest(context()).input_hash)
        self.assertEqual(len(provider.calls), 2)

    def test_rejects_prohibited_environmental_claims_while_allowing_colors(self):
        for banned_term in ("umweltfreundlich", "Umweltfreundliche", "nachhaltig", "Nachhaltigkeit", "klimaneutral", "eco-friendly"):
            ctx = SuggestionContext(
                source_title=f"Brand Chair {banned_term} Cotton 45 cm",
                verified_facts=(
                    VerifiedFact("otto:title:brand", "brand", "Brand", preserve_in_title=True),
                    VerifiedFact("otto:title:material", "material", "Cotton"),
                    VerifiedFact("otto:title:size", "size", "45 cm", preserve_in_title=True),
                ),
                taxonomy=(),
                attribute_candidates=(),
            )
            service, provider = self.service(valid_output(title=f"Brand Cotton Chair {banned_term} 45 cm", attributes=[]))
            with self.subTest(banned_term=banned_term), self.assertRaises(AISuggestionError) as raised:
                service.suggest(ctx)
            self.assertEqual(raised.exception.code, "AI_TITLE_PROHIBITED_TERM")
            self.assertIn("umweltfreundlich", provider.calls[0]["instructions"])
            self.assertIn("nachhaltig", provider.calls[0]["instructions"])

        color_ctx = SuggestionContext(
            source_title="Brand Chair Grün Cotton 45 cm",
            verified_facts=(
                VerifiedFact("otto:title:brand", "brand", "Brand", preserve_in_title=True),
                VerifiedFact("otto:title:material", "material", "Cotton"),
                VerifiedFact("otto:title:size", "size", "45 cm", preserve_in_title=True),
            ),
            taxonomy=(),
            attribute_candidates=(),
        )
        color_service, _ = self.service(valid_output(title="Brand Cotton Chair Grün 45 cm", attributes=[]))
        result = color_service.suggest(color_ctx)
        self.assertEqual(result.title, "Brand Cotton Chair Grün 45 cm")

    def test_dropped_title_fact_and_conflicting_attributes_are_rejected(self):
        service, _ = self.service(valid_output(title="Brand Chair 45 cm", attributes=[]))
        with self.assertRaises(AISuggestionError) as raised:
            service.suggest(context())
        self.assertEqual(raised.exception.code, "AI_TITLE_FACT_DROPPED")

        duplicate_values = json.dumps({
            "title": "Brand Cotton Chair 45 cm",
            "attributes": [
                {"name": "Material", "value": "Cotton", "sourceRefs": ["otto:title:material"]},
                {"name": "Material", "value": "Cotton", "sourceRefs": ["otto:title:material"]},
            ],
        })
        service, _ = self.service(duplicate_values)
        with self.assertRaises(AISuggestionError) as raised:
            service.suggest(context())
        self.assertEqual(raised.exception.code, "AI_ATTRIBUTE_CONFLICT")

    def test_attribute_vision_prompt_requires_schema_types_and_forbids_placeholders(self):
        from services.ai_service import ATTRIBUTE_VISION_INSTRUCTIONS

        self.assertIn("INTEGER", ATTRIBUTE_VISION_INSTRUCTIONS)
        self.assertIn("FLOAT", ATTRIBUTE_VISION_INSTRUCTIONS)
        self.assertIn("STRING", ATTRIBUTE_VISION_INSTRUCTIONS)
        self.assertIn("unbekannt", ATTRIBUTE_VISION_INSTRUCTIONS)
        self.assertIn("attributeSchema", ATTRIBUTE_VISION_INSTRUCTIONS)

    def test_natural_german_rewrite_rephrases_source_title_for_any_length_and_retries_unchanged(self):
        ctx = SuggestionContext(
            source_title="Brauner Wohnzimmer Holz Couchtisch Edelstahlfüße Eleganter Sofatisch",
            verified_facts=(),
            taxonomy=(),
            attribute_candidates=(),
            category="Couchtisch",
            allow_natural_german_rewrite=True,
        )
        # Allows natural German prepositions/inflections from sourceTitle on <=70 titles without bullet-point specs
        service, provider = self.service(
            valid_output(title="Eleganter Wohnzimmer-Couchtisch aus braunem Holz mit Edelstahlfüßen", attributes=[])
        )
        result = service.suggest(ctx)
        self.assertEqual(result.title, "Eleganter Wohnzimmer-Couchtisch aus braunem Holz mit Edelstahlfüßen")
        sent_input = provider.calls[0]["input_data"]
        self.assertNotIn("productDescription", sent_input)
        self.assertNotIn("bulletPoints", sent_input)
        self.assertEqual(sent_input["category"], "Couchtisch")

        # Retries once if first response repeats sourceTitle identically
        responses = iter([
            valid_output(title="Brauner Wohnzimmer Holz Couchtisch Edelstahlfüße Eleganter Sofatisch", attributes=[]),
            valid_output(title="Eleganter Holz-Sofatisch mit Edelstahlfüßen in Braun", attributes=[]),
        ])

        class TwoStepProvider:
            settings = OpenAISettings(api_key="never-print-this", model="test-model")
            def __init__(self):
                self.calls = []
            def create_structured_response(self, **kwargs):
                self.calls.append(kwargs)
                return next(responses)

        retry_provider = TwoStepProvider()
        retried = AISuggestionService(retry_provider, enabled=True).suggest(ctx)
        self.assertEqual(len(retry_provider.calls), 2)
        self.assertEqual(retried.title, "Eleganter Holz-Sofatisch mit Edelstahlfüßen in Braun")

        # Blocks unverified dimensions (like bullet-point dimensions 160x50) and environmental claims
        bad_num_service, _ = self.service(valid_output(title="Sofatisch aus Holz Braun 160 x 50 cm", attributes=[]))
        with self.assertRaises(AISuggestionError) as raised_num:
            bad_num_service.suggest(ctx)
        self.assertEqual(raised_num.exception.code, "AI_TITLE_UNVERIFIED_TERM")

        bad_env_service, _ = self.service(valid_output(title="Nachhaltiger Sofatisch aus Holz Braun", attributes=[]))
        with self.assertRaises(AISuggestionError) as raised_env:
            bad_env_service.suggest(ctx)
        self.assertEqual(raised_env.exception.code, "AI_TITLE_PROHIBITED_TERM")

    def test_copywriter_prompt_enforces_70_char_limit_and_premium_rules(self):
        from services.ai_service import (
            _INSTRUCTIONS,
            _REWRITE_RETRY_INSTRUCTIONS,
            PROMPT_VERSION,
            build_otto_title_context_data,
            contains_duplicated_title_word,
        )

        self.assertEqual(PROMPT_VERSION, "ottorestart-content-suggestion-ottoflow-v10")
        self.assertFalse(contains_duplicated_title_word("3+1 Braun – 3-Sitzer, 2-Sitzer & Sessel, Chesterfield", category="Polstergarnitur"))
        self.assertTrue(contains_duplicated_title_word("Gartensofa GARTENSOFA Braun", category="Gartensofa"))
        for instr in (_INSTRUCTIONS, _REWRITE_RETRY_INSTRUCTIONS):
            self.assertIn("STRICT MAXIMUM 70 characters", instr)
            self.assertNotIn("hard max: **115 characters**", instr)
            self.assertIn("FIELD MAPPING (what to trust", instr)
            self.assertIn("Primary source of truth — `sourceTitle`", instr)
            self.assertIn("MULTI-PIECE SET RULE", instr)
            self.assertIn("NO DIMENSIONS / MEASUREMENTS", instr)
            self.assertIn("OTTO Category Prefix & Anti-Duplication Rule", instr)
            self.assertIn("verifiedFacts", instr)
            self.assertIn("sourceTitle", instr)
            self.assertIn("NO invented model name", instr)
            self.assertIn("HARD BLACKLIST (NEVER OUTPUT)", instr)
            self.assertIn("LEGAL AND FACTUAL FIDELITY", instr)
            self.assertNotIn("Output: Sideboard-Set MONACO", instr)
            self.assertNotIn("Output: Ecksofa SORRENTO", instr)
            self.assertNotIn("Output: Sideboard-Set KELVAA", instr)

        desc_text, bullets, facts = build_otto_title_context_data(
            {
                "description": "<p>Eleganter <b>Couchtisch</b></p>",
                "bulletPoints": ["Material: Holz/Edelstahl", "Maße: 160 x 50 x 37 cm"],
                "attributes": [
                    {"name": "Farbe", "values": ["Braun"]},
                    {"name": "Optik", "values": ["Textiloptik"]},
                    {"name": "Ausführung", "values": ["Keine Ausführung"]},
                    {"name": "Irrelevant", "values": ["Ignore"]},
                ],
            },
            extra_attributes={
                "Farbe": "Cognac",
                "Anzahl Zierkissen": "2",
                "Bullet Point 4": "Mit 2 Zierkissen",
            },
        )
        self.assertEqual(desc_text, "<p>Eleganter <b>Couchtisch</b></p>")
        self.assertEqual(bullets, ("Material: Holz/Edelstahl", "Maße: 160 x 50 x 37 cm", "Mit 2 Zierkissen"))
        self.assertEqual(
            [(f.field, f.value, f.preserve_in_title) for f in facts],
            [("Farbe", "Cognac", False), ("Optik", "Textiloptik", False), ("Anzahl Zierkissen", "2", False)],
        )

        bullet_ctx = SuggestionContext(
            source_title="Brauner Wohnzimmer Holz Couchtisch Edelstahlfüße Eleganter Sofatisch",
            verified_facts=facts,
            taxonomy=(),
            attribute_candidates=(),
            product_description=desc_text,
            category="Couchtisch",
            bullet_points=bullets,
            allow_natural_german_rewrite=True,
            product_id="4067282152571",
        )
        bullet_service, bullet_provider = self.service(
            valid_output(title="Couchtisch 160 cm Cognac – Holz & Edelstahl", attributes=[])
        )
        bullet_res = bullet_service.suggest(bullet_ctx)
        self.assertEqual(bullet_res.title, "Couchtisch 160 cm Cognac – Holz & Edelstahl")
        sent_bullet_input = bullet_provider.calls[0]["input_data"]
        self.assertEqual(
            sent_bullet_input["bulletPoints"],
            ["Material: Holz/Edelstahl", "Maße: 160 x 50 x 37 cm", "Mit 2 Zierkissen"],
        )
        self.assertEqual(sent_bullet_input["productDescription"], "Eleganter Couchtisch")
        self.assertEqual(sent_bullet_input["productId"], "4067282152571")

    def test_reasoning_model_gpt6_luna_sends_reasoning_effort_and_raises_budget(self):
        captured = {}

        def transport(host, path, headers, body, timeout):
            captured.update(host=host, path=path, body=json.loads(body), timeout=timeout)
            return HTTPResponse(200, response_document('{"title":"Sideboard VERONA","attributes":[]}'))

        env = {
            "OTTORESTART_OPENAI_API_KEY": "server-secret",
            "OTTORESTART_OPENAI_MODEL": "gpt-6-luna",
            "OTTORESTART_OPENAI_REASONING_EFFORT": "medium",
            "OTTORESTART_OPENAI_TIMEOUT_SECONDS": "30",
            "OTTORESTART_OPENAI_MAX_OUTPUT_TOKENS": "1200",
        }
        settings = OpenAISettings.from_environment(env)
        self.assertEqual(settings.reasoning_effort, "medium")

        client = OpenAIResponsesClient(settings, enabled=True, transport=transport)
        client.create_structured_response(
            instructions="Return JSON.",
            input_data={"sourceTitle": "x"},
            schema_name="suggestion",
            schema={"type": "object", "additionalProperties": False},
        )
        self.assertEqual(captured["body"]["model"], "gpt-6-luna")
        self.assertEqual(captured["body"]["reasoning"], {"effort": "medium"})
        self.assertGreaterEqual(captured["body"]["max_output_tokens"], 4096)
        self.assertGreaterEqual(captured["timeout"], 60)

    def test_preparation_title_proposal_applies_account_gpt6_luna_preference(self):
        from unittest.mock import patch
        from jobs.preparation_handler import _title_proposal
        from runtime_mode import RuntimeConfig, RuntimeMode
        from services.ai_model_settings import AccountAIPreference

        captured = {}

        def fake_transport(host, path, headers, body, timeout):
            captured["body"] = json.loads(body)
            captured["timeout"] = timeout
            return HTTPResponse(
                200,
                response_document('{"title":"Sideboard VERONA Braun – Massivholz Design","attributes":[]}'),
            )

        env = {
            "OTTORESTART_OPENAI_API_KEY": "server-secret",
            "OTTORESTART_OPENAI_MODEL": "gpt-4o-mini",
        }
        config = RuntimeConfig(mode=RuntimeMode.PRODUCTION, openai_enabled=True)
        with patch("integrations.openai_client._https_transport", side_effect=fake_transport):
            result = _title_proposal(
                "Sehr langer alter Produktname fuer das Sideboard Verona aus braunem Massivholz mit Tuere",
                config,
                env,
                category="Sideboard",
                ai_preference=AccountAIPreference(model="gpt-6-luna", reasoning_effort="medium"),
            )
        self.assertEqual(result, "Sideboard VERONA Braun – Massivholz Design")
        self.assertEqual(captured["body"]["model"], "gpt-6-luna")
        self.assertEqual(captured["body"]["reasoning"], {"effort": "medium"})

    def test_duplicated_category_or_model_words_are_rejected_and_retried(self):
        from services.ai_service import contains_duplicated_title_word

        self.assertTrue(contains_duplicated_title_word("Gartensofa GARTENSOFA Braun – Rattan", category="Gartensofa"))
        self.assertTrue(contains_duplicated_title_word("TV-Lowboard LOWBOARD Beige – Holzoptik", category="Lowboard"))
        self.assertTrue(contains_duplicated_title_word("Holztisch TISCH Braun – Massivholz", category="Esstisch"))
        self.assertFalse(contains_duplicated_title_word("Gartensofa Braun – Rattan, 294 x 294 x 230 cm", category="Gartensofa"))
        self.assertFalse(contains_duplicated_title_word("Gartenhaus aus Holz 200 cm", category="Gartenhaus"))

        responses = iter([
            valid_output(title="Gartensofa GARTENSOFA Braun – Rattan, 294 x 294 x 230 cm", attributes=[]),
            valid_output(title="Gartensofa Braun – Rattan, 294 x 294 x 230 cm", attributes=[]),
        ])

        class RetryDuplicateProvider:
            settings = OpenAISettings(api_key="never-print-this", model="gpt-6-luna", reasoning_effort="medium")
            def __init__(self):
                self.calls = []
            def create_structured_response(self, **kwargs):
                self.calls.append(kwargs)
                return next(responses)

        provider = RetryDuplicateProvider()
        ctx = SuggestionContext(
            source_title="Designer Möbel Hochwertig Gartensofa Polster Braun Sofas Terrasse Couchen",
            verified_facts=(),
            taxonomy=(),
            attribute_candidates=(),
            product_description="294 x 294 x 230 cm",
            category="Gartensofa",
            bullet_points=("Rattan",),
            allow_natural_german_rewrite=True,
        )
        res = AISuggestionService(provider, enabled=True).suggest(ctx)
        self.assertEqual(len(provider.calls), 2)
        self.assertEqual(res.title, "Gartensofa Braun – Rattan, 294 x 294 x 230 cm")
        self.assertIn("Gartensofa GARTENSOFA", provider.calls[1]["instructions"])

        bad_service, _ = self.service(valid_output(title="Gartensofa GARTENSOFA Braun – Rattan", attributes=[]))
        with self.assertRaises(AISuggestionError) as dup_err:
            bad_service.suggest(ctx)
        self.assertEqual(dup_err.exception.code, "AI_TITLE_DUPLICATE_TERM")

    def test_invented_all_caps_model_names_and_unverified_numbers_are_rejected_and_retried(self):
        ctx = SuggestionContext(
            source_title="Designer Möbel Hochwertig Gartensofa Polster Braun Sofas Terrasse Couchen",
            verified_facts=(),
            taxonomy=(),
            attribute_candidates=(),
            product_description="294 x 294 x 230 cm",
            category="Gartensofa",
            bullet_points=("Rattan",),
            allow_natural_german_rewrite=True,
        )

        # Invented ALL-CAPS model name triggers retry and falls back cleanly
        responses = iter([
            valid_output(title="Gartensofa MAVVA Braun – Rattan, 294 x 294 x 230 cm", attributes=[]),
            valid_output(title="Gartensofa Braun – Rattan, 294 x 294 x 230 cm", attributes=[]),
        ])

        class RetryUnverifiedProvider:
            settings = OpenAISettings(api_key="never-print-this", model="gpt-6-luna", reasoning_effort="medium")
            def __init__(self):
                self.calls = []
            def create_structured_response(self, **kwargs):
                self.calls.append(kwargs)
                return next(responses)

        provider = RetryUnverifiedProvider()
        res = AISuggestionService(provider, enabled=True).suggest(ctx)
        self.assertEqual(len(provider.calls), 2)
        self.assertEqual(res.title, "Gartensofa Braun – Rattan, 294 x 294 x 230 cm")
        self.assertIn("invented or unverified term", provider.calls[1]["instructions"])

        # Unverified numeric dimensions are still rejected
        bad_service, _ = self.service(
            valid_output(title="Gartensofa Braun – Rattan, 310 x 294 x 230 cm", attributes=[])
        )
        with self.assertRaises(AISuggestionError) as err:
            bad_service.suggest(ctx)
        self.assertEqual(err.exception.code, "AI_TITLE_UNVERIFIED_TERM")

    def test_overlong_and_blacklisted_titles_are_retried_once(self):
        ctx = SuggestionContext(
            source_title="Sofagarnitur 3+1 Sitzer Sessel Garnitur Modern Relax Sessel Möbel Neu Luxus",
            verified_facts=(
                VerifiedFact("otto:attr:0:Farbe", "Farbe", "Beige"),
                VerifiedFact("otto:attr:1:Bezug", "Bezug", "Textil"),
                VerifiedFact("otto:attr:2:Set-Info", "Set-Info", "3 Sitzer/Sessel"),
                VerifiedFact("otto:attr:3:Anzahl Teile", "Anzahl Teile", "2"),
            ),
            taxonomy=(),
            attribute_candidates=(),
            category="Sofa",
            bullet_points=("Beige Sofagarnitur mit braunen Holzfüßen",),
            allow_natural_german_rewrite=True,
        )

        # >70 chars triggers automatic length retry
        long_responses = iter([
            valid_output(title="Sofagarnitur 3+1 Beige – 3-Sitzer & Sessel mit Textilbezug, Holzfüßen und Wellenunterfederung", attributes=[]),
            valid_output(title="Sofagarnitur 3+1 Beige – 3-Sitzer & Sessel, Textil, Holzfüße", attributes=[]),
        ])

        class SeqProvider:
            settings = OpenAISettings(api_key="never-print-this", model="gpt-6-luna", reasoning_effort="medium")
            def __init__(self, seq):
                self._seq = seq
                self.calls = []
            def create_structured_response(self, **kwargs):
                self.calls.append(kwargs)
                return next(self._seq)

        len_provider = SeqProvider(long_responses)
        len_res = AISuggestionService(len_provider, enabled=True).suggest(ctx)
        self.assertEqual(len(len_provider.calls), 2)
        self.assertEqual(len_res.title, "Sofagarnitur 3+1 Beige – 3-Sitzer & Sessel, Textil, Holzfüße")
        self.assertIn("exceeded the strict 70-character limit", len_provider.calls[1]["instructions"])

        # Hard blacklist word ("Luxus") triggers automatic retry
        spam_responses = iter([
            valid_output(title="Luxus Sofagarnitur 3+1 Beige – 3-Sitzer & Sessel, Textil", attributes=[]),
            valid_output(title="Sofagarnitur 3+1 Beige – 3-Sitzer & Sessel, Textil, Holzfüße", attributes=[]),
        ])
        spam_provider = SeqProvider(spam_responses)
        spam_res = AISuggestionService(spam_provider, enabled=True).suggest(ctx)
        self.assertEqual(len(spam_provider.calls), 2)
        self.assertEqual(spam_res.title, "Sofagarnitur 3+1 Beige – 3-Sitzer & Sessel, Textil, Holzfüße")
        self.assertIn("blacklisted promotional word", spam_provider.calls[1]["instructions"])


if __name__ == "__main__":
    unittest.main()
