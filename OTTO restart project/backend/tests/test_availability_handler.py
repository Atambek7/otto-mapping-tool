from __future__ import annotations

import unittest
from types import SimpleNamespace

from jobs.availability_handler import create_availability_executor, create_availability_verify_executor
from jobs.service import JobExecutionError


class AvailabilityHandlerTests(unittest.TestCase):
    def test_disabled_flag_stops_before_database_or_client_construction(self) -> None:
        calls: list[str] = []

        def forbidden_engine_provider():
            calls.append("database")
            raise AssertionError("disabled availability write must not access the database")

        def forbidden_client_factory(account, config):
            calls.append("client")
            raise AssertionError("disabled availability write must not construct an OTTO client")

        executor = create_availability_executor(
            forbidden_engine_provider,
            environment={
                "OTTORESTART_MODE": "PRODUCTION",
                "OTTORESTART_OTTO_READ_ENABLED": "true",
                "OTTORESTART_AVAILABILITY_WRITE_ENABLED": "false",
            },
            client_factory=forbidden_client_factory,
        )
        job = SimpleNamespace(
            job_type="otto.availability.quantity",
            account="XL",
            id="00000000-0000-4000-8000-000000000001",
            payload={
                "action": "QUANTITY",
                "availabilityAttemptId": "00000000-0000-4000-8000-000000000002",
            },
        )
        with self.assertRaises(JobExecutionError) as raised:
            executor(job)
        self.assertEqual(raised.exception.code, "OTTO_AVAILABILITY_WRITE_DISABLED")
        self.assertEqual(calls, [])

    def test_wrong_job_type_is_rejected_without_runtime_access(self) -> None:
        executor = create_availability_executor(
            lambda: self.fail("invalid job must stop before database access"), environment={}
        )
        job = SimpleNamespace(job_type="otto.product.submit", account="XL", id="x", payload={})
        with self.assertRaises(JobExecutionError) as raised:
            executor(job)
        self.assertEqual(raised.exception.code, "INVALID_AVAILABILITY_JOB")

    def test_verify_executor_requires_otto_read_and_valid_payload(self) -> None:
        executor = create_availability_verify_executor(
            lambda: self.fail("disabled OTTO read must stop before database access"),
            environment={
                "OTTORESTART_MODE": "PRODUCTION",
                "OTTORESTART_OTTO_READ_ENABLED": "false",
                "OTTORESTART_AVAILABILITY_WRITE_ENABLED": "true",
            },
        )
        job = SimpleNamespace(
            job_type="otto.availability.verify",
            account="XL",
            id="00000000-0000-4000-8000-000000000003",
            payload={"action": "QUANTITY", "attemptId": "00000000-0000-4000-8000-000000000004"},
        )
        with self.assertRaises(JobExecutionError) as raised:
            executor(job)
        self.assertEqual(raised.exception.code, "OTTO_READ_DISABLED")
        self.assertTrue(raised.exception.retryable)

        bad_job = SimpleNamespace(job_type="otto.availability.verify", account="XL", id="x", payload={"action": "BAD"})
        with self.assertRaises(JobExecutionError) as bad_raised:
            executor(bad_job)
        self.assertEqual(bad_raised.exception.code, "INVALID_AVAILABILITY_VERIFY_JOB")

    def test_verification_exhausted_unknown_mismatch_triggers_single_auto_retry(self) -> None:
        from unittest.mock import MagicMock, patch
        from services.availability_service import record_availability_verification_exhausted

        attempt_id = "00000000-0000-4000-8000-000000000010"
        operation_id = "00000000-0000-4000-8000-000000000020"
        attempt = {
            "id": attempt_id,
            "operation_id": operation_id,
            "action": "QUANTITY",
            "target_sku": "SKU-1",
            "status": "UNKNOWN",
        }
        conn = MagicMock()
        with (
            patch("services.availability_service._resolve_attempt_row", return_value=(attempt, {}, {})),
            patch("services.availability_service._next_manual_retry_number", return_value=1),
            patch("services.availability_service.retry_rejected_availability_step") as retry_mock,
            patch("services.availability_service._record_event"),
        ):
            res = record_availability_verification_exhausted(
                conn, account="JV", attempt_id=attempt_id, error_code="OTTO_AVAILABILITY_VALUE_MISMATCH"
            )
        self.assertEqual(res, {"autoRetried": True})
        retry_mock.assert_called_once()

        with (
            patch("services.availability_service._resolve_attempt_row", return_value=(attempt, {}, {})),
            patch("services.availability_service._next_manual_retry_number", return_value=1),
            patch("services.availability_service.retry_rejected_availability_step") as retry_mock_404,
            patch("services.availability_service._record_event"),
        ):
            res_404 = record_availability_verification_exhausted(
                conn, account="JV", attempt_id=attempt_id, error_code="HTTP_404"
            )
        self.assertEqual(res_404, {"autoRetried": True})
        retry_mock_404.assert_called_once()

        with (
            patch("services.availability_service._resolve_attempt_row", return_value=(attempt, {}, {})),
            patch("services.availability_service._next_manual_retry_number", return_value=2),
            patch("services.availability_service.retry_rejected_availability_step") as retry_mock_2,
            patch("services.availability_service._record_event"),
        ):
            res_2 = record_availability_verification_exhausted(
                conn, account="JV", attempt_id=attempt_id, error_code="OTTO_AVAILABILITY_VALUE_MISMATCH"
            )
        self.assertEqual(res_2, {"autoRetried": False})
        retry_mock_2.assert_not_called()


if __name__ == "__main__":
    unittest.main()
