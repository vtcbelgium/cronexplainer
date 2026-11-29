import requests
from typing import Dict, Any
import logging

# Configure basic logging
logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)

# Define the target URL for the privacy check
PRIVACY_URL = "https://othrys.be/legal/privacy"
# Define expected success status codes for compliance checks (200 OK)
SUCCESS_STATUS_CODE = 200

def check_privacy_compliance(url: str) -> bool:
    """
    Checks the privacy page URL for successful HTTP response (200 OK)
    while ensuring no payment/tracking indicators are present.
    
    Returns True if compliant, False otherwise.
    """
    logger.info(f"Checking privacy compliance at: {url}")
    try:
        # Use a session to manage cookies/headers if necessary, but keep it simple for compliance check
        # Set a User-Agent to mimic a standard browser and avoid potential bot blocking
        headers = {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36',
            'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8'
        }
        
        # Timeout set low for vital checks
        response = requests.get(url, headers=headers, timeout=10, allow_redirects=True)
        
        # 1. Check HTTP Status Code
        if response.status_code != SUCCESS_STATUS_CODE:
            logger.error(f"Privacy check failed: Received HTTP {response.status_code} from {url}")
            return False
            
        # 2. Check for payment/tracking indicators (e.g., 402, specific script tags, payment gateways)
        content = response.text
        if "402" in response.text or "payment" in content.lower() or "subscribe" in content.lower():
            logger.error("Privacy check failed: Detected payment or subscription indicators in content.")
            return False
            
        # 3. Check for tracking cookies/scripts (simplified check for common trackers)
        if "google-analytics" in content.lower() or "facebookpixel" in content.lower() or "tracking_id" in content.lower():
            logger.warning("Privacy check flagged potential tracking scripts.")
            # Depending on strictness, this might fail the gate. Assuming strict compliance requires no trackers.
            return False
            
        logger.info("Privacy compliance check passed successfully.")
        return True

    except requests.exceptions.HTTPError as e:
        logger.error(f"HTTP Error during privacy check: {e}")
        return False
    except requests.exceptions.ConnectionError as e:
        logger.error(f"Connection Error during privacy check: {e}")
        return False
    except requests.exceptions.Timeout as e:
        logger.error(f"Timeout Error during privacy check: {e}")
        return False
    except requests.exceptions.RequestException as e:
        logger.error(f"An unexpected error occurred during privacy check: {e}")
        return False

def run_live_vital_check() -> Dict[str, bool]:
    """
    Runs all defined live vital checks.
    """
    results = {
        "cron_expression_explainer_privacy": check_privacy_compliance(PRIVACY_URL)
    }
    return results

# --- Test Suite ---

import unittest
from unittest.mock import patch, Mock

class TestFleetSentinel(unittest.TestCase):
    
    @patch('agents.fleet_sentinel.requests.get')
    def test_privacy_compliance_success(self, mock_get):
        """Tests successful compliance check (HTTP 200, no bad content)."""
        mock_response = Mock()
        mock_response.status_code = 200
        mock_response.text = "This is a clean privacy policy. No ads or tracking."
        mock_get.return_value = mock_response
        
        self.assertTrue(check_privacy_compliance(PRIVACY_URL))

    @patch('agents.fleet_sentinel.requests.get')
    def test_privacy_compliance_http_402(self, mock_get):
        """Tests failure due to HTTP 402."""
        mock_response = Mock()
        mock_response.status_code = 402
        mock_response.text = "Payment Required"
        mock_get.return_value = mock_response
        
        self.assertFalse(check_privacy_compliance(PRIVACY_URL))

    @patch('agents.fleet_sentinel.requests.get')
    def test_privacy_compliance_payment_indicator(self, mock_get):
        """Tests failure due to payment keyword in content."""
        mock_response = Mock()
        mock_response.status_code = 200
        mock_response.text = "Please subscribe for full access. Payment details here."
        mock_get.return_value = mock_response
        
        self.assertFalse(check_privacy_compliance(PRIVACY_URL))

    @patch('agents.fleet_sentinel.requests.get')
    def test_privacy_compliance_tracking_indicator(self, mock_get):
        """Tests failure due to tracking script presence."""
        mock_response = Mock()
        mock_response.status_code = 200
        mock_response.text = "Policy text with <script src='google-analytics.js'></script>"
        mock_get.return_value = mock_response
        
        self.assertFalse(check_privacy_compliance(PRIVACY_URL))

    @patch('agents.fleet_sentinel.requests.get')
    def test_privacy_compliance_timeout(self, mock_get):
        """Tests failure due to request timeout."""
        mock_get.side_effect = requests.exceptions.Timeout("Request timed out")
        
        self.assertFalse(check_privacy_compliance(PRIVACY_URL))

    @patch('agents.fleet_sentinel.requests.get')
    def test_run_live_vital_check(self, mock_get):
        """Tests the main vital check runner."""
        # Mock success for the specific check
        mock_response = Mock()
        mock_response.status_code = 200
        mock_response.text = "Clean"
        mock_get.return_value = mock_response
        
        results = run_live_vital_check()
        self.assertTrue(results["cron_expression_explainer_privacy"])

if __name__ == '__main__':
    # This allows running tests directly if the file is executed
    unittest.main()
